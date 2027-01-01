"""Install only on a Mac explicitly authorized for encrypted backup retrieval."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

label = 'com.raksadigital.surat.monitor'
home = Path.home()
directory = home / 'Library/Application Support/OfficeLetterSystem'
target = home / 'Library/LaunchAgents' / (label + '.plist')
task = dict(Label=label, ProgramArguments=['/usr/bin/python3','-B',str(directory/'external74.py'),'check'],
            StartInterval=1800, RunAtLoad=True, ProcessType='Background', Umask=0o077)


def install():
    os.umask(0o077)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.is_symlink() or directory.stat().st_mode & 0o077:
        raise PermissionError('Private directory required')
    for name in ('operations.py','sealed.py','external74.py'):
        shutil.copyfile(Path(__file__).resolve().parent/name, directory/name)
    subprocess.run(task['ProgramArguments'],check=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('xb') as f:
        plistlib.dump(task,f)
    subprocess.run(['/usr/bin/plutil','-lint',target],check=True)
    subprocess.run(['/bin/launchctl','bootstrap','gui/'+str(os.getuid()),target],check=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--install']:
        install()
    elif sys.argv[1:] == ['--preview']:
        sys.stdout.buffer.write(plistlib.dumps(task))
    else:
        sys.exit('Choose --preview or --install')
