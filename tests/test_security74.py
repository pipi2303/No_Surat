from copy import deepcopy
import json
from pathlib import Path
import tempfile
import time
import unittest
from ops import security74 as security


class SecurityTests(unittest.TestCase):
    def test_only_private_ports_and_no_privileged_containers(self):
        app = dict(Config=dict(User='1000:1000'), State=dict(Health=dict(Status='healthy')),
                   Mounts=[dict(Type='volume')], HostConfig=dict(
                       PortBindings={'3000/tcp':[{'HostIp':'127.0.0.1','HostPort':'3174'}]},
                       ReadonlyRootfs=True, CapDrop=['ALL'], SecurityOpt=['no-new-privileges:true'],
                       PidsLimit=192, Privileged=False, NetworkMode='default', PidMode='',
                       LogConfig=dict(Type='json-file',Config={'max-size':'10m','max-file':'3'})))
        db = deepcopy(app)
        db['HostConfig']['PortBindings'] = {}
        db['NetworkSettings'] = dict(Networks={'dev-app-surat_internal':{}})
        self.assertTrue(all(security.checks(app, db).values()))
        db['HostConfig']['PortBindings'] = {'5432/tcp': [{}]}
        app['HostConfig']['Privileged'] = True
        app['HostConfig']['PortBindings']['3000/tcp'][0]['HostIp'] = '0.0.0.0'
        result = security.checks(app, db)
        self.assertFalse(result['db_private'])
        self.assertFalse(result['app_isolation'])
        self.assertFalse(result['loopback'])

    def test_summary_never_reports_stale_or_incomplete_as_clean(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'status'
            for age, scan in [(0,'alert'),(0,'incomplete'),(100000,'clean')]:
                path.write_text(json.dumps(dict(time=time.time()-age,scan=scan,failed=[])))
                self.assertNotIn('tidak ada deteksi',security.summary(path))
