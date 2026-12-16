'use strict';
// Run the shipping Electron main and preload against a loopback-only dev renderer.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { compileFixture, fixtureClient } = require('./check-control.cjs');

async function run() {
  assert.equal(process.platform, 'win32');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mira-shortcut-qa-'));
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile);
  // A disposable, pre-consented test profile keeps acceptance independent of human dialog clicks.
  fs.writeFileSync(path.join(profile, 'computer-control-consent.json'), '{"allowed":true}');
  const progress = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && /^\/(?:registered|target|handed-back|error)$/.test(req.url)) {
      req.setEncoding('utf8');
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => { progress.push([req.url, body.slice(0, 300)]); res.writeHead(204).end(); });
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    if (req.url !== '/') return res.end('<title>QA companion</title>');
    res.end(`<!doctype html><title>MIRA shortcut fixture</title><script>
      const post = (name, text = '') => fetch('/'+name,{method:'POST', body:text});
      const bridge = window.miraDesktop;
      async function native(args) {
        const response = await bridge.invokeTool({name:'computer.control', arguments:args});
        if (!response.ok) throw Error(response.error);
        return typeof response.output === 'string' ? JSON.parse(response.output) : response.output;
      }
      (async () => {
        bridge.onSystemControlShortcut(async target => {
          try {
            if (!target?.ticket || target.app.toLowerCase() !== 'mirafixture.exe') throw Error('Shortcut selected an unexpected window.');
            await post('target',target.app);
            for(let i=0;i<50 && !document.hasFocus();i++) await new Promise(r=>setTimeout(r,20));
            if (!document.hasFocus()) throw Error('MIRA did not receive foreground focus.');
            const started = await native({operation:'begin',goal:'Verify the selected QA window.',targetTicket:target.ticket});
            if (!started.success || !started.sessionId) throw Error(started.message || 'Window handoff failed.');
            await native({operation:'cancel',sessionId:started.sessionId});
            await post('handed-back');
          } catch (error) { await post('error', String(error)); }
        });
        if (!(await bridge.setSystemControlShortcut(true))) throw Error('Cannot register real global shortcut.');
        await post('registered');
      })().catch(e => post('error',String(e)));
    </script>`);
  });
  async function wait(name) {
    for(let i=0; i<160; i++) {
      const error = progress.find(e=>e[0]==='/error');
      if(error) throw Error(error[1]);
      if(progress.some(e=>e[0]==='/'+name)) return;
      await delay(100);
    }
    throw Error('Timed out waiting for '+name);
  }
  let electron, fixture;
  try {
    const exe = compileFixture(dir);
    server.listen(3000,'127.0.0.1'); await once(server,'listening');
    const repo=path.resolve(__dirname,'../..');
    electron=spawn(require('electron'), ['.', '--dev', '--user-data-dir='+profile], {cwd:repo,stdio:'inherit'});
    await wait('registered');
    fixture=fixtureClient(exe);
    let view = await fixture.read();
    if (view.unavailable) throw Error(view.unavailable);
    for (let i = 0; i < 30 && view.foreground !== view.first; i++) {
      await delay(50);
      view = await fixture.request('report');
    }
    assert.equal(view.foreground, view.first, 'Test form must have foreground focus.');
    await fixture.request('shortcut');
    await wait('target');
    await wait('handed-back');
    const restored = await fixture.request('report');
    assert.equal(restored.foreground, view.first, 'The fixture did not independently confirm foreground restoration.');
    assert.equal(restored.note, '');
    console.log('Windows Electron shortcut selected the foreground form and verified focus handback through the shipped preload and IPC.');
  } finally {
    if (fixture) await fixture.close();
    if (electron && electron.exitCode === null && !electron.signalCode) { const stopped=once(electron,'exit'); electron.kill(); await stopped; }
    if (server.listening) server.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
}
run().catch(error => { console.error(error.message); process.exitCode=1; });
