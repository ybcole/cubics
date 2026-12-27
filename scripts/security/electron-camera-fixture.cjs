"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

// Own synthetic page: large raster, nested frame and animated filtered content.
// No third-party assets, credentials, screenshots or customer content in logs.
function serveCameraFixture(req, res) {
  if (!['/motion-guest', '/motion-nested'].includes(req.url)) return false;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  if (req.url === '/motion-nested') res.end('<!doctype html><p>Nested rendering fixture</p>');
  else res.end(`<!doctype html><style>body{margin:0;height:4000px}canvas{width:227px;height:80px;filter:drop-shadow(0 0 8px #555)}iframe{width:280px;height:100px}</style>
    <input id="draft"><canvas width="7263" height="2561"></canvas><iframe src="/motion-nested"></iframe>
    <script>window.identity=Math.random().toString(36);const c=document.querySelector('canvas'),ctx=c.getContext('2d');
    ctx.fillStyle='#9ab';ctx.fillRect(0,0,c.width,c.height);let tick=0;
    function paint(){ctx.fillStyle=tick++%2?'#456':'#789';ctx.fillRect(0,0,200,200);requestAnimationFrame(paint)}paint();</script>`);
  return true;
}

async function testCameraGuestContinuity({ win, origin, webContents, until }) {
  win.show(); win.focus();
  // ADR-0019: camera pan/zoom/WASD keep live native surfaces; only a dragged
  // tab is blanked while `.react-rnd.dragging` is present. Reuse the real
  // production selectors so this native fixture fails if they regress.
  const css = fs.readFileSync(path.resolve(__dirname, '../../src/app/globals.css'), 'utf8');
  const dragRule = css.slice(css.indexOf("  .react-rnd.dragging iframe,"), css.indexOf("  .canvas-interactive iframe,"));
  assert.match(dragRule, /\.react-rnd\.dragging iframe,\s*\.react-rnd\.dragging webview,\s*\.react-rnd\.dragging video \{ visibility: hidden; pointer-events: none; \}/, 'Drag blanking CSS missing');
  assert.match(dragRule, /\.react-rnd\.dragging \.widget-card-body \{ background: var\(--color-surface\); \}/, 'Drag body CSS missing');
  assert.match(css, /\.canvas-interactive iframe,[\s\S]*?\.canvas-interactive webview,[\s\S]*?pointer-events: none !important;/, 'Interactive camera guard CSS missing');
  const id = await win.webContents.executeJavaScript(`(async()=>{
    const partition=await window.cubics.getBrowserPartition('tab','widget_motion','user_test');
    const style=document.createElement('style');style.id='motion-style';style.textContent=${JSON.stringify(css.slice(css.indexOf("  .react-rnd {"), css.indexOf("  .react-resizable-handle {")))};
    document.head.appendChild(style);
    const root=document.createElement('div');root.id='motion-world';root.style.cssText='position:fixed;left:0;top:0;width:100000px;height:100000px;transform-origin:0 0';
    const card=document.createElement('div');card.className='react-rnd';card.dataset.cameraGuest='true';card.style.cssText='position:absolute;left:100px;top:100px;width:640px;height:480px';
    const body=document.createElement('div');body.id='motion-body';body.className='widget-card-body';body.style.cssText='width:640px;height:480px';
    const guest=document.createElement('webview');guest.id='motion-view';guest.setAttribute('partition',partition);guest.style.cssText='display:inline-flex;width:100%;height:100%';
    const ready=new Promise(resolve=>guest.addEventListener('dom-ready',resolve,{once:true}));
    guest.src=${JSON.stringify(origin + '/motion-guest')};body.appendChild(guest);card.appendChild(body);root.appendChild(card);document.body.appendChild(root);
    await ready;return guest.getWebContentsId();
  })()`);
  const guest = webContents.fromId(id);
  assert.ok(guest && !guest.isDestroyed());
  const initial = await guest.executeJavaScript(`(async()=>{
    document.querySelector('#draft').value='preserve unsaved draft';scrollTo(0,300);
    const Audio=window.AudioContext||window.webkitAudioContext;
    if(Audio){window.motionAudio=new Audio();const oscillator=motionAudio.createOscillator(),gain=motionAudio.createGain();gain.gain.value=0;oscillator.connect(gain).connect(motionAudio.destination);oscillator.start();await motionAudio.resume().catch(()=>{});}
    return {identity:window.identity,draft:document.querySelector('#draft').value,scroll:scrollY,audio:window.motionAudio?.state};
  })()`, true);
  // Native capturePage remains available for streaming/capture while the
  // guest stays mounted under a moving camera transform.
  const capture = await guest.capturePage();
  assert.ok(!capture.isEmpty(), 'Native guest capture was empty');
  const timings = await win.webContents.executeJavaScript(`(async()=>{
    const root=document.querySelector('#motion-world'),guest=document.querySelector('#motion-view'),body=document.querySelector('#motion-body');
    const card=body.parentElement,results={};
    for(const mode of ['camera','drag','interactive']){
      card.classList.remove('dragging');root.classList.remove('canvas-interactive');
      if(mode==='drag')card.classList.add('dragging');
      if(mode==='interactive')root.classList.add('canvas-interactive');
      const intervals=[];let previous=0;
      for(let frame=0;frame<40;frame++)await new Promise((resolve,reject)=>requestAnimationFrame(time=>{try{
        if(previous)intervals.push(time-previous);previous=time;
        root.style.transform='translate('+((frame%7)*9)+'px,'+((frame%5)*7)+'px) scale('+(0.7+(frame%9)*0.03)+')';
        const style=getComputedStyle(guest);
        if(mode==='camera'&&(style.display==='none'||style.visibility==='hidden'||style.pointerEvents==='none'))throw Error('Camera motion blanked the live guest');
        if(mode==='drag'&&(style.visibility!=='hidden'||style.pointerEvents!=='none'))throw Error('Dragged tab did not blank its live guest');
        if(mode==='interactive'&&(style.pointerEvents!=='none'||style.visibility==='hidden'))throw Error('Interactive camera guard hid the guest');
        if(body.clientWidth!==640||body.clientHeight!==480)throw Error('Guest body geometry changed');
        resolve();
      }catch(error){reject(error)}}));
      intervals.sort((a,b)=>a-b);results[mode]={median:intervals[Math.floor(intervals.length/2)],p95:intervals[Math.floor(intervals.length*0.95)]};
    }
    card.classList.remove('dragging');root.classList.remove('canvas-interactive');root.style.transform='none';
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(getComputedStyle(guest).visibility==='hidden')throw Error('Guest did not restore after drag');
    return results;
  })()`);
  assert.equal(guest.isDestroyed(), false);
  const restored = await guest.executeJavaScript(`({identity:window.identity,draft:document.querySelector('#draft').value,scroll:scrollY,audio:window.motionAudio?.state})`);
  assert.deepEqual(restored, initial, 'Motion or drag changed guest memory/form/scroll/audio-context state');
  assert.equal(await win.webContents.executeJavaScript("document.querySelector('#motion-view').getWebContentsId()"), id);
  console.log('M10_NATIVE_CAMERA_TIMINGS:' + JSON.stringify(timings));
  console.log('M10_NATIVE_CAMERA_PASS: live camera surfaces, drag blanking, interactive guard, native capture and guest state preservation');
  await guest.executeJavaScript('window.motionAudio?.close()');
  await win.webContents.executeJavaScript("document.querySelector('#motion-world').remove();document.querySelector('#motion-style').remove()");
  await until(() => guest.isDestroyed());
}
module.exports = { serveCameraFixture, testCameraGuestContinuity };
