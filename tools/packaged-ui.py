from pathlib import Path
import subprocess,tempfile,json,time,urllib.request,re
from playwright.sync_api import sync_playwright
r=Path(__file__).resolve().parent.parent;profile=Path(tempfile.mkdtemp(prefix='api-change-ledger-packaged-'));user=profile/'user';exts=profile/'extensions';settings=user/'User';settings.mkdir(parents=True)
(settings/'settings.json').write_text(json.dumps({'workbench.startupEditor':'none','window.dialogStyle':'custom','telemetry.telemetryLevel':'off','update.mode':'none','chat.disableAIFeatures':True,'editor.fontSize':15,'editor.minimap.enabled':False,'security.workspace.trust.enabled':False}))
cli='/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';subprocess.run([cli,'--user-data-dir='+str(user),'--extensions-dir='+str(exts),'--install-extension='+str(r/'api-change-ledger-1.0.0.vsix'),'--force'],check=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
log=(r/'reports/packaged-host.log').open('w');process=subprocess.Popen(['/Applications/Visual Studio Code.app/Contents/MacOS/Code','--user-data-dir='+str(user),'--extensions-dir='+str(exts),'--skip-welcome','--skip-release-notes','--disable-workspace-trust','--disable-gpu','--remote-debugging-port=19111','--new-window',str(r/'samples/candidate.yaml')],stdout=log,stderr=subprocess.STDOUT)
results=[]
try:
 end=time.time()+30
 while time.time()<end:
  try:
   with urllib.request.urlopen('http://127.0.0.1:19111/json/version',timeout=1) as x: json.load(x)
   break
  except Exception: time.sleep(.3)
 with sync_playwright() as play:
  browser=play.chromium.connect_over_cdp('http://127.0.0.1:19111',timeout=15000);page=None;end=time.time()+15
  while page is None and time.time()<end:
   page=next((p for c in browser.contexts for p in c.pages if 'workbench' in p.url),None)
   if page is None: time.sleep(.2)
  if page is None: raise RuntimeError('No packaged host page')
  page.bring_to_front();page.set_viewport_size({'width':1440,'height':950});page.locator('.monaco-workbench').wait_for(timeout=15000);page.locator('.monaco-editor[data-uri]').first.wait_for(timeout=15000)
  page.locator('.monaco-editor[data-uri] .view-lines').first.click(position={'x':20,'y':10});page.keyboard.press('Meta+Shift+P');field=page.locator('.quick-input-widget input:visible').first;field.wait_for(timeout=7000);title='API Change Ledger: Open and Compare Sample Pair';field.fill('>'+title);row=page.locator('.quick-input-list .monaco-list-row').filter(has_text='Open and Compare Sample Pair').first;row.wait_for(timeout=10000);row.click()
  report=page.locator('.monaco-editor .view-lines').filter(has_text='API Change Ledger').last;report.wait_for(timeout=15000);text=report.inner_text()
  text=text.replace('\xa0',' ');print('Rendered report overview:',repr(text[-700:]),flush=True)
  assert 'Free core analysis' in text and 'operation-removed' in text and '**2**' in text
  results.append('Installed VSIX command opened real bundled specs and rendered the expected overview + first breaking finding')
  assert page.locator('.editor-group-container:visible').count() == 2
  results.append('Sample sources and report use two readable editor groups; report reuses the candidate group')
  page.get_by_text(re.compile(r'API Change Ledger Free: 2 breaking')).first.wait_for(timeout=7000)
  results.append('Installed VSIX reported free mode and local-only result')
  page.screenshot(path=str(r/'assets/workspace.png'))
  (r/'reports/packaged-ui-tests.json').write_text(json.dumps({'passed':True,'results':results},indent=2));print('API_CHANGE_LEDGER_PACKAGED_UI_PASS',flush=True);browser.close()
except Exception:
 try: page.screenshot(path=str(r/'reports/packaged-ui-failure.png'))
 except Exception: pass
 raise
finally:
 if process.poll() is None: process.terminate();process.wait(timeout=15)
 log.close()
