"""Encrypted No Surat archives. Only the disposable staging area holds plaintext."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile

BUNDLE = 'backup.tar.gpg'


def key_file(roots, path=None):
    if path is None:
        path = Path(os.environ['BACKUP_KEY_FILE'])
    info = path.lstat()
    if (not path.is_absolute() or not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_mode & 0o077 or info.st_size > 129
            or any(parent.resolve() in path.resolve().parents for parent in (*roots, Path(__file__).resolve().parents[1]))):
        raise ValueError('Use a private key file outside storage and repository')
    if not re.fullmatch(rb'[0-9a-fA-F]{64}\n?', path.read_bytes()):
        raise ValueError('Expected a 32-byte random secret in hex')
    if not shutil.which('gpg'):
        raise RuntimeError('GnuPG is required')
    return path


def crypt(source, target, key, decrypt=False):
    with tempfile.TemporaryDirectory(dir='/tmp') as home, key.open('rb') as secret:
        cmd = ['gpg','--no-options','--homedir',home,'--batch','--no-tty','--pinentry-mode','loopback',
               '--no-symkey-cache','--passphrase-fd','0','--output',str(target)]
        mode = ['--decrypt'] if decrypt else ['--cipher-algo','AES256','--symmetric']
        subprocess.run(cmd + mode + [str(source)], stdin=secret, check=True, timeout=3600)


def checksum(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024*1024), b''):
            digest.update(block)
    return digest.hexdigest()


def checked(directory):
    data = directory / BUNDLE
    marker = directory / 'sha256'
    if (directory.is_symlink() or data.is_symlink() or marker.is_symlink() or not data.is_file()
            or not marker.is_file() or marker.stat().st_size != 64
            or checksum(data) != marker.read_text()):
        raise ValueError('Encrypted backup checksum mismatch')
    return data


def seal(archive, destination, key):
    with tempfile.TemporaryDirectory(dir=archive.parent) as folder:
        plain = Path(folder) / 'backup.tar'
        with tarfile.open(plain, 'w') as tar:
            for name in ['manifest.json', 'database.dump', 'uploads']:
                tar.add(archive / name, arcname=name)
        with tempfile.TemporaryDirectory(dir=destination.parent) as staging:
            bundle = Path(staging) / 'bundle'
            bundle.mkdir(mode=0o700)
            crypt(plain, bundle / BUNDLE, key)
            (bundle / 'sha256').write_text(checksum(bundle / BUNDLE))
            if destination.exists():
                raise FileExistsError(destination)
            bundle.rename(destination)


def replicate(source, destination):
    data = checked(source)
    with tempfile.TemporaryDirectory(dir=destination.parent) as folder:
        bundle = Path(folder) / 'copy'
        bundle.mkdir(mode=0o700)
        shutil.copyfile(data, bundle / BUNDLE)
        shutil.copyfile(source / 'sha256', bundle / 'sha256')
        checked(bundle)
        if destination.exists():
            raise FileExistsError(destination)
        bundle.rename(destination)


def unseal(directory, work, key):
    plain = work / 'backup.tar'
    try:
        crypt(checked(directory), plain, key, decrypt=True)
    except subprocess.CalledProcessError as error:
        raise ValueError('Cannot decrypt backup') from error
    archive = work / 'archive'
    archive.mkdir(mode=0o700)
    (archive / 'uploads').mkdir(mode=0o700)
    with tarfile.open(plain, 'r:') as tar:
        for member in tar:
            if member.name == 'uploads' and member.isdir():
                continue
            if not member.isfile() or not re.fullmatch(
                    r'manifest\.json|database\.dump|uploads/[a-zA-Z0-9_.-]+', member.name):
                raise ValueError('Invalid archive entry')
            with tar.extractfile(member) as src, (archive / member.name).open('xb') as out:
                shutil.copyfileobj(src, out)
    return archive


if __name__ == '__main__':
    import argparse
    os.umask(0o077)
    parser = argparse.ArgumentParser(description='Decrypt a trusted backup into a new private directory')
    parser.add_argument('bundle', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    destination = args.output.resolve()
    if (args.output.is_symlink() or destination.exists() or args.bundle.resolve() in destination.parents
            or Path(__file__).resolve().parents[1] in destination.parents):
        parser.error('Use a new directory outside the repository')
    with tempfile.TemporaryDirectory(dir=destination.parent) as folder:
        restored = unseal(args.bundle, Path(folder), key_file([args.bundle.resolve().parent]))
        restored.rename(destination)
    print('Decrypted. Run recovery.py verify before using the data.')
