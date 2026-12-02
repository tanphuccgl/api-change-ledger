from pathlib import Path
import subprocess,tempfile
r=Path(__file__).resolve().parent.parent;(r/'reports').mkdir(exist_ok=True)
p=Path(tempfile.mkdtemp(prefix='api-change-ledger-vscode-'))
cmd=['/Applications/Visual Studio Code.app/Contents/MacOS/Code','--user-data-dir='+str(p/'user'),'--extensions-dir='+str(p/'extensions'),'--disable-extensions','--skip-welcome','--skip-release-notes','--disable-workspace-trust','--disable-gpu','--remote-debugging-port=19111','--extensionDevelopmentPath='+str(r),'--extensionTestsPath='+str(r/'test-host.js')]
with (r/'reports/host.log').open('w') as log: result=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
print('Isolated VS Code host exit:',result.returncode)
if result.returncode: print((r/'reports/host.log').read_text()[-4000:])
raise SystemExit(result.returncode)
