"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function moduleAt(file,extra={},requireMock){const context={exports:{},AbortController,Blob,Uint8Array,atob,console,performance,setTimeout,clearTimeout,...extra,require:requireMock??(()=>({}))};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../../',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,context);return context.exports;}
const{createPreviewCoordinator}=moduleAt('src/lib/canvas/preview-cache.ts');
const{createPreviewMotion}=moduleAt('src/lib/canvas/preview-motion.ts');
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function pool(limits){
 const jobs=new Map(),released=[],published=[];let time=0,every=null,stops=0;
 const work={enqueue:(key,run)=>jobs.set(key,run),cancel:key=>jobs.delete(key)};
 const cache=createPreviewCoordinator(work,{now:()=>time,every:fn=>{every=fn;return 1;},stop(){stops++;every=null;}},limits);
 const image=(name,bytes=20,pixels=100)=>({url:'blob:'+name,bytes,pixels,release(){released.push(name);}});
 return{cache,jobs,released,published,image,get stops(){return stops;},advance(ms){time+=ms;every?.();},
  add(name,capture=async()=>image(name)){return cache.register(capture,url=>published.push([name,url]));},
  async drain(){for(let i=0;i<100&&jobs.size;i++){const[key,fn]=[...jobs][0];jobs.delete(key);fn();await settle();}},
  one(){const[key,fn]=[...jobs][0];jobs.delete(key);fn();},
 };
}

test('M11 bounded preview cache serializes capture and only captures visible guests',async()=>{
 const h=pool();let active=0,maximum=0;
 const make=name=>h.add(name,async()=>{active++;maximum=Math.max(maximum,active);await Promise.resolve();active--;return h.image(name);});
 const a=make('a'),b=make('b'),off=make('off');a.visible(true);b.visible(true);await h.drain();
 assert.equal(maximum,1);assert.equal(h.cache.stats().count,2);assert.equal(h.published.some(([name])=>name==='off'),false);
 a.dispose();b.dispose();off.dispose();assert.equal(h.cache.stats().count,0);assert.equal(h.stops,1);
});

test('M11 cached preview LRU respects image, encoded-byte and decoded-pixel budgets',async()=>{
 for(const limits of[{count:2,bytes:1000,pixels:1000},{count:8,bytes:45,pixels:1000},{count:8,bytes:1000,pixels:210}]){
  const h=pool(limits),a=h.add('a'),b=h.add('b'),c=h.add('c');a.visible(true);b.visible(true);c.visible(true);await h.drain();
  const s=h.cache.stats();assert.ok(s.count<=limits.count);assert.ok(s.bytes<=limits.bytes);assert.ok(s.pixels<=limits.pixels);
  assert.ok(h.released.includes('a'));a.dispose();b.dispose();c.dispose();assert.equal(h.released.length,3);
 }
});

test('M11 exact input snapshots install immediately and abort cleanly at the budget',async()=>{
 const h=pool(),a=h.add('a',async()=>h.image('exact'));
 a.visible(true);
 assert.equal(await a.instant(new AbortController().signal,1000000),true);
 assert.equal(h.cache.stats().count,1);
 assert.ok(h.published.some(([name,image])=>name==='a'&&image.url==='blob:exact'));
 const b=h.add('b',async()=>{await new Promise(r=>setTimeout(r,20));return h.image('late');});
 b.visible(true);const aborted=new AbortController();
 const pending=b.instant(aborted.signal,1000000);aborted.abort();
 assert.equal(await pending,false);assert.equal(h.published.some(([name])=>name==='b'),false);
 a.dispose();b.dispose();
});

test('M05 deleting a tab before preview publication releases its prepared image',async()=>{
 const h=pool(),a=h.add('a');a.visible(true);h.one();await settle();assert.equal(h.published.length,0);
 a.dispose();await h.drain();assert.deepEqual(h.released,['a']);assert.equal(h.cache.stats().count,0);assert.equal(h.published.length,0);
});

test('M05 navigation/reset aborts in-flight preview capture and rejects stale images',async()=>{
 const h=pool();let resolve,signal;
 const a=h.add('a',s=>{signal=s;return new Promise(done=>{resolve=done;});});a.visible(true);h.one();await settle();
 a.invalidate();assert.equal(signal.aborted,true);resolve(h.image('stale'));await settle();a.dispose();await h.drain();
 assert.deepEqual(h.released,['stale']);assert.equal(h.published.length,0);
});

test('M11 missing/failed captures retry and refresh only while visible',async()=>{
 const h=pool();let attempts=0;
 const a=h.add('a',async()=>{attempts++;throw new Error('capture unavailable');});a.visible(true);await h.drain();
 assert.equal(attempts,1);assert.equal(h.published.length,0);a.visible(false);h.advance(3000);await h.drain();assert.equal(attempts,1);
 a.visible(true);await h.drain();assert.equal(attempts,2);a.dispose();assert.equal(h.jobs.size,0);
});

function motion(){let now=0,id=0;const timers=new Map(),changes=[];
 const m=createPreviewMotion({now:()=>now,schedule:(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;},cancel:id=>timers.delete(id)}, {x:0,y:0,zoom:1},value=>changes.push(value));
 return{m,timers,changes,advance(to){while(true){const next=[...timers].filter(([,v])=>v.at<=to).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;timers.delete(next[0]);next[1].fn();}now=to;}};
}

test('M10 fast movement switches previews once across quick bursts and restores after quiet',()=>{
 const h=motion();h.advance(16);h.m.sample({x:100,y:0,zoom:1},1000);assert.deepEqual(h.changes,[true]);
 h.advance(150);h.m.sample({x:200,y:0,zoom:1.5},1000);h.advance(449);assert.deepEqual(h.changes,[true]);
 h.advance(450);assert.deepEqual(h.changes,[true,false]);
});

test('M10 all camera motion is protected; held pan remains a preview until release',()=>{
 const h=motion(),hold={};h.advance(16);h.m.sample({x:1,y:0,zoom:1},1000);assert.deepEqual(h.changes,[true]);
 h.m.hold(hold);h.advance(32);h.m.sample({x:101,y:0,zoom:1},1000);h.advance(5000);assert.deepEqual(h.changes,[true]);
 h.m.release(hold);h.advance(5299);assert.deepEqual(h.changes,[true]);h.advance(5300);assert.deepEqual(h.changes,[true,false]);
});

test('M10 preview-mode disposal cancels timers and restores live visuals',()=>{
 const h=motion();h.advance(16);h.m.sample({x:500,y:0,zoom:1},1000);h.m.dispose();h.advance(10000);
 assert.deepEqual(h.changes,[true,false]);assert.equal(h.timers.size,0);
});

function preparer(){const jobs=new Map(),revoked=[],removed=[];let resized=0,encoded=0,resolveDecode;
 class Image{set src(value){this.url=value;}decode(){return new Promise(resolve=>{resolveDecode=resolve;});}removeAttribute(name){removed.push(name);}}
 const work={epoch:0,enqueue:(key,fn)=>jobs.set(key,fn),cancel:key=>jobs.delete(key)};
 const exports=moduleAt('src/lib/browser/useTabPreview.ts',{Image,URL:{createObjectURL:()=> 'blob:private-local',revokeObjectURL:url=>revoked.push(url)}},name=>{
  if(name==='react')return{};if(name.includes('deferred-work'))return{canvasWork:work};if(name.includes('preview-cache'))return{createPreviewCoordinator};return{};
 });
 const native={isEmpty:()=>false,getSize:()=>({width:1920,height:1080}),resize(options){resized++;assert.ok(options.width*options.height<=3000000);return this;},toDataURL:()=>{encoded++;return 'data:image/png;base64,AQID';}};
 return{jobs,revoked,removed,native,work,get encoded(){return encoded;},prepare:exports.prepareGuestPreview,get resized(){return resized;},decode(){resolveDecode();},flush(){const[key,fn]=[...jobs][0];jobs.delete(key);fn();}};
}

test('M11 native readback completion does not encode eagerly during renewed movement',async()=>{
 const h=preparer(),abort=new AbortController(),guest={isConnected:true,capturePage:async()=>h.native};
 const promise=h.prepare(guest,abort.signal);await settle();assert.equal(h.encoded,0);assert.equal(h.jobs.size,1);
 h.flush();assert.equal(h.encoded,1);h.decode();const image=await promise;
 assert.equal(image.url,'blob:private-local');assert.ok(image.pixels<=6e6);image.release();image.release();assert.equal(h.revoked.length,1);
});

test('M11 captures that overlap input, a moving/hidden guest or a changed aspect are discarded',async()=>{
 const h=preparer();
 const raced={isConnected:true,closest:()=>null,capturePage:async()=>{h.work.epoch++;return h.native;}};
 await assert.rejects(h.prepare(raced,new AbortController().signal),/Preview canceled/);
 assert.equal(h.resized,0);assert.equal(h.jobs.size,0);
 const moving={isConnected:true,closest:()=>({}),capturePage:async()=>h.native};
 await assert.rejects(h.prepare(moving,new AbortController().signal),/Preview canceled/);
 assert.equal(h.resized,0);assert.equal(h.jobs.size,0);
 const wrongAspect={isConnected:true,clientWidth:640,clientHeight:480,closest:()=>null,capturePage:async()=>h.native};
 await assert.rejects(h.prepare(wrongAspect,new AbortController().signal),/aspect changed/);
 assert.equal(h.resized,0);assert.equal(h.jobs.size,0);
});

test('M11 encoding is abandoned when camera input resumes before the idle stage',async()=>{
 const h=preparer(),abort=new AbortController();
 const guest={isConnected:true,capturePage:async()=>h.native};
 const promise=h.prepare(guest,abort.signal);await settle();assert.equal(h.jobs.size,1);
 h.work.epoch++;h.flush();
 await assert.rejects(promise,/Preview canceled/);
 assert.equal(h.encoded,0);assert.equal(h.jobs.size,0);
});

test('M05 revocation cancels queued image preparation and revokes decoded local URLs',async()=>{
 const h=preparer(),abort=new AbortController(),guest={isConnected:true,capturePage:async()=>h.native};
 const first=h.prepare(guest,abort.signal);await settle();abort.abort();await assert.rejects(first);assert.equal(h.jobs.size,0);assert.equal(h.resized,0);
 const next=new AbortController(),second=h.prepare(guest,next.signal);await settle();h.flush();next.abort();await assert.rejects(second);
 assert.deepEqual(h.revoked,['blob:private-local']);h.decode();await settle();assert.equal(h.revoked.length,1);
});

test('M18 pan, zoom and WASD stay live; only a moved tab blanks instead of a still',()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../../',file),'utf8');
 const personal=read('src/components/PersonalTabView.tsx'),streamed=read('src/components/StreamedTabView.tsx'),css=read('src/app/globals.css'),page=read('src/components/SpaceCanvasPage.tsx');
 // Tabs no longer capture or display snapshots at all.
 for (const view of [personal, streamed]) {
  assert.doesNotMatch(view, /useTabPreview|camera-preview|data-camera-preview|data-preview-dragging|captureInstantSnapshot/);
  assert.match(view, /data-camera-guest="true"/);
 }
 // Camera motion must NOT hide guest content: always live.
 assert.doesNotMatch(css, /\[data-camera-moving="true"\] [^{]*webview/);
 assert.doesNotMatch(css, /\[data-camera-moving="true"\] [^{]*video/);
 // A moved tab blanks (the old still replacement), keyed to that card only.
 assert.match(css, /\.react-rnd\.dragging webview/);
 assert.match(css, /\.react-rnd\.dragging \.widget-card-body \{ background: var\(--color-surface\); \}/);
 // The camera stays on the compositor while moving.
 assert.match(page, /willChange: "transform"/);
 assert.match(page, /translate3d\(\$\{-x\}px, \$\{-y\}px, 0\) scale\(\$\{z\}\)/);
});

test('M11 oversized guest surfaces decline native readback',async()=>{
 const h=preparer(),abort=new AbortController();let captures=0;
 await assert.rejects(h.prepare({isConnected:true,clientWidth:100000,clientHeight:100000,capturePage:async()=>{captures++;return h.native;}},abort.signal),/too large/);
 assert.equal(captures,0);assert.equal(h.jobs.size,0);
});


test('M10 protection begins before the first transform and rapid inputs extend its deadline',()=>{
 const h=motion();h.m.begin();assert.deepEqual(h.changes,[true]);
 h.advance(299);h.m.begin();h.advance(598);assert.deepEqual(h.changes,[true]);
 h.advance(599);assert.deepEqual(h.changes,[true,false]);
});

test('M11 transient capture failure preserves the last good preview until navigation invalidates it',async()=>{
 const h=pool();let fail=false;
 const a=h.add('a',async()=>{if(fail)throw Error('readback failed');return h.image('good');});
 a.visible(true);await h.drain();fail=true;h.advance(1500);await h.drain();
 assert.equal(h.cache.stats().count,1);assert.deepEqual(h.released,[]);
 a.invalidate();assert.deepEqual(h.released,['good']);assert.equal(h.cache.stats().count,0);a.dispose();
});

test('M11 DOM-ready guests can prepare a preview while subresources are still loading',async()=>{
 const h=preparer(),abort=new AbortController();
 const promise=h.prepare({isConnected:true,isLoading:()=>true,capturePage:async()=>h.native},abort.signal);
 await settle();h.flush();h.decode();const image=await promise;assert.equal(image.url,'blob:private-local');image.release();
});


test('M10 retained pre-update motion controllers cannot block pan, zoom or WASD',()=>{
 const file=path.resolve(__dirname,'../../src/components/SpaceCanvasPage.tsx');
 const source=fs.readFileSync(file,'utf8');
 const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const calls=[];
 const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(ast)==='previewMotionRef.current?.begin')calls.push(node.getText(ast));ts.forEachChild(node,visit);};
 visit(ast);assert.equal(calls.length,4,'All four movement entry points are covered');
 for(const current of [null,{sample(){},hold(){},release(){},dispose(){}}]){
  const context={previewMotionRef:{current}};
  for(const call of calls)assert.doesNotThrow(()=>vm.runInNewContext(call,context));
 }
 let starts=0;for(const call of calls)vm.runInNewContext(call,{previewMotionRef:{current:{begin(){starts++;}}}});
 assert.equal(starts,4,'Current controllers still activate protection before movement');
 assert.match(source,/\[roomId, createPreviewMotion\]/,'Factory replacement must recreate the effect controller');
});


test('M11 adaptive snapshot budget retains forty prepared tab images instead of eight',async()=>{
 const h=pool(),budgets=[];
 const records=Array.from({length:40},(_,i)=>h.add(String(i),async(_signal,maxPixels)=>{budgets.push(maxPixels);return h.image(String(i),1000,maxPixels);}));
 records.forEach(record=>record.visible(true));await h.drain();
 assert.equal(h.cache.stats().count,40);assert.equal(h.released.length,0);
 assert.ok(budgets.every(budget=>budget===1600000));assert.ok(h.cache.stats().pixels<=64000000);
 records.forEach(record=>record.dispose());assert.equal(h.cache.stats().count,0);
});

test('M11 missing snapshots get idle capture priority over refreshing cached tabs',async()=>{
 const h=pool(),order=[];
 const a=h.add('a',async()=>{order.push('a');return h.image('a');});a.visible(true);await h.drain();
 const b=h.add('b',async()=>{order.push('b');return h.image('b');});a.refresh();b.visible(true);await h.drain();
 assert.deepEqual(order,['a','b','a']);a.dispose();b.dispose();
});

test('M11 snapshot encoding scales down to the per-tab decoded pixel budget',async()=>{
 const h=preparer(),abort=new AbortController();
 const promise=h.prepare({isConnected:true,capturePage:async()=>h.native},abort.signal,20000);
 await settle();h.flush();h.decode();const image=await promise;assert.ok(image.pixels<=20000);image.release();
});

test('M18 dragging blanks only the moved tab and pauses background capture',()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../../',file),'utf8');
 const page=read('src/components/SpaceCanvasPage.tsx'),css=read('src/app/globals.css'),streamed=read('src/components/StreamedTabView.tsx');
 // Resize and drag share handlers but only a drag gets the blanking class.
 assert.match(page, /className=\{`react-rnd \$\{isDragging && !resizing \? "dragging" : ""\}[^`]*`\}/);
 assert.match(page, /canvasWork\.hold\(widgetWorkHold\.current\)/);
 assert.match(page, /canvasWork\.release\(widgetWorkHold\.current\)/);
 // The placeholder is a plain surface (no label) and never appears while resizing.
 assert.match(css, /\.react-rnd\.dragging \.widget-drag-placeholder \{ display: flex; \}/);
 assert.match(streamed, /className="widget-drag-placeholder" aria-hidden style=\{\{ display: isDragging && !isResizing \? "flex" : "none" \}\} \/>/);
});
test('M18 streaming tabs stay live during camera motion and reflow while resizing',()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../../',file),'utf8');
 const view=read('src/components/StreamedTabView.tsx'),css=read('src/app/globals.css'),page=read('src/components/SpaceCanvasPage.tsx');
 // Owner page and viewer video are not hidden by pan/zoom anymore.
 assert.match(view, /data-camera-guest="true"/);
 assert.doesNotMatch(css, /\[data-camera-moving="true"\] [^{]*webview/);
 assert.doesNotMatch(css, /\[data-camera-moving="true"\] [^{]*video/);
 // Resizing is never marked as dragging, so its live page keeps reflowing.
 assert.match(page, /const \[resizing, setResizing\] = useState\(false\)/);
 assert.match(page, /setResizing\(true\);/);
 assert.match(page, /setResizing\(false\);/);
 assert.match(page, /className=\{`react-rnd \$\{isDragging && !resizing \? "dragging" : ""\}[^`]*`\}/);
 assert.match(view, /isResizing\?: boolean;/);
 assert.match(view, /display: isDragging && !isResizing \? "flex" : "none"/);
});

test('M18 the direct stream re-requests after a reconnect without reloading the tab',()=>{
 const fs=require("node:fs"),path=require("node:path");
 const view=fs.readFileSync(path.resolve(__dirname,'../../src/components/StreamedTabView.tsx'),'utf8');
 assert.match(view,/const socketId = useHub\(\(s\) => s\.socketId\)/);
 assert.match(view,/\[streaming, widget\.id, attachStream, socketId\]/);
});

test('M18 Home personal tabs use the same guest layout as the space canvas',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const personal=fs.readFileSync(path.resolve(__dirname,'../../src/components/PersonalTabView.tsx'),'utf8');
 const streamed=fs.readFileSync(path.resolve(__dirname,'../../src/components/StreamedTabView.tsx'),'utf8');
 // Home previously dropped the guest straight into the card body, so its
 // webview kept the old pixel size on resize/fullscreen. Mirror the space
 // structure: a flexible clipped wrapper whose guest fills it exactly.
 assert.match(personal,/className="widget-card-body flex-1 min-h-0 flex flex-col"/);
 assert.match(personal,/<div ref=\{stageRef\} className="flex-1 min-h-0 relative overflow-hidden">/);
 assert.match(streamed,/const stageRef = useRef<HTMLDivElement>\(null\)/);
 assert.match(streamed,/new ResizeObserver\(schedule\)/);
 assert.match(streamed,/width: guestBox \? `\$\{guestBox\.width\}px` : "100%"/);
 // Home feeds the guest its measured layout pixels so free resize, fullscreen
 // and window resize actually reflow the embedded page.
 assert.match(personal,/const stageRef = useRef<HTMLDivElement>\(null\)/);
 assert.match(personal,/new ResizeObserver\(schedule\)/);
 assert.match(personal,/width: guestBox \? `\$\{guestBox\.width\}px` : "100%"/);
 assert.match(personal,/height: guestBox \? `\$\{guestBox\.height\}px` : "100%"/);
});

test('M18 a tab drag blanks only that tab; the camera never hides content',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const page=fs.readFileSync(path.resolve(__dirname,'../../src/components/SpaceCanvasPage.tsx'),'utf8');
 const css=fs.readFileSync(path.resolve(__dirname,'../../src/app/globals.css'),'utf8');
 // Wheel, pan and WASD still announce motion (diagnostics + effect suppression),
 // but that flag no longer hides guests.
 const begins=(page.match(/previewMotionRef\.current\?\.begin\?\.\(\)/g)||[]).length;
 assert.ok(begins>=3);
 assert.match(page,/world\.dataset\.cameraMoving = "true"/);
 assert.doesNotMatch(css,/\[data-camera-moving="true"\] [^{]*(webview|video|iframe)\s*\{[^}]*visibility: hidden/);
 // Per-Rnd drag class blanks only the moved card.
 assert.match(css,/\.react-rnd\.dragging webview/);
 assert.match(page,/className=\{`react-rnd \$\{isDragging && !resizing \? "dragging" : ""\}[^`]*`\}/);
});
