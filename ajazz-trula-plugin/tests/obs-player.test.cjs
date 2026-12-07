const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const script=readFileSync(require('node:path').join(__dirname,'../plugin/obs-player.js'),'utf8');
const request={requestId:'request-1',url:'https://youtu.be/dMMUH_ZpbB0',user:'Viewer',redeemedAt:'2026-01-01T00:00:00Z'};

function fixture(overlay=false) {
  const storage=new Map(),calls=[];
  const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
  const order={id:'from-history',track:{id:123,title:'Starboy',platform:'youtube',externalId:'dMMUH_ZpbB0'}};
  const events=[{id:'event-1',type:'redemption',initiator:{platform:'twitch',displayName:'viewer'},createDttm:'2026-01-01 00:00:00',order}];
  const settings={panel:{orderVolume:5,playlistVolume:7},source:{orderVolume:50,playlistVolume:50}};
  const playback={isPlaying:false,isStarted:false,startTime:0};
  const player={state:{currentTrack:{id:'first'}},dispatch({type}){playback.isPlaying=type==='PLAY';},setNextTrack(){player.state.currentTrack={id:'next'};},setPrevTrack(){player.state.currentTrack={id:'previous'};}};
  const ordersProvider={orders:[],fetchNextPage(){}};
  const trackControls={get currentTrack(){return player.state.currentTrack;},setCurrentTrack(track){player.state.currentTrack=track;},receivedTrack(){}};
  const query={queryKey:['settings'],state:{data:settings}};
  let pending;
  const queryClient={getQueryCache(){return {getAll:()=>[query]};},async invalidateQueries(){for(const [section,fields] of Object.entries(pending)) Object.assign(settings[section],fields);}};
  const provider={settings:overlay?{...settings,panel:{orderVolume:25,playlistVolume:35}}:settings,setPatch(value){assert.equal(value,undefined);provider.settings=settings;}};
  const fibers=[{memoizedProps:{value:player}},{memoizedState:{memoizedState:playback}},{memoizedProps:{value:provider}},{memoizedProps:{value:queryClient}},{memoizedProps:{value:ordersProvider}},{memoizedProps:{value:trackControls}}];
  fibers.forEach((fiber,i)=>fiber.sibling=fibers[i+1]);
  const root={child:fibers[0]}, container={__reactContainer$test:{stateNode:{current:root}}};
  const location={origin:'https://trula.io',pathname:'/cp/events',href:'https://trula.io/cp/events?token=test'};
  const context=vm.createContext({localStorage,location,URL,URLSearchParams,AbortSignal,document:{querySelectorAll:()=>[container]},setTimeout,fetch:async(url,options)=>{
    calls.push({url,method:options.method||'GET'});
    assert.equal(options.headers.token,'test');
    if(url.startsWith('/api/v1/widget/panel/events?'))return {ok:true,json:async()=>({data:events})};
    if(url==='/api/v1/widget/panel/orders/actions/add') {
      assert.equal(options.method,'POST');
      assert.deepEqual(JSON.parse(options.body),{orderId:order.id});
      ordersProvider.orders.push(order);
      return {ok:true};
    }
    assert.equal(url,'/api/v1/widget/panel/');
    pending=JSON.parse(options.body);
    return {ok:true};
  }});
  return {run:vm.runInContext('('+script+')',context),settings,playback,location,root,player,storage,calls,order,events,ordersProvider};
}
test('reads the mounted OBS player and follows manual changes',async()=>{
  const f=fixture(); assert.equal((await f.run('test','read')).playing,false);
  f.playback.isPlaying=true; f.settings.panel.orderVolume=11;
  const current=await f.run('test','read');assert.equal(current.playing,true);assert.equal(current.panel.orderVolume,11);
});
test('pause/play use the existing dispatcher; track commands confirm a new track',async()=>{
  const f=fixture();assert.equal((await f.run('test','togglePlay')).playing,true);
  assert.equal((await f.run('test','togglePlay')).playing,false);
  await f.run('test','nextTrack');assert.equal(f.player.state.currentTrack.id,'next');
  await f.run('test','prevTrack');assert.equal(f.player.state.currentTrack.id,'previous');
});
test('patch rereads panel settings and preserves the other output',async()=>{
  const f=fixture();const state=await f.run('test','patch',{source:{orderVolume:0,playlistVolume:0}});
  assert.equal(state.source.orderVolume,0);assert.equal(state.panel.orderVolume,5);assert.equal(state.panel.playlistVolume,7);
});
test('wrong token or origin cannot control the panel',async()=>{
  const f=fixture();await assert.rejects(f.run('wrong','togglePlay'),/Wrong panel/);
  f.location.origin='https://example.com';await assert.rejects(f.run('test','togglePlay'),/Wrong panel/);
  assert.equal(f.playback.isPlaying,false);
});
test('manual slider overlay cannot mask a confirmed mute',async()=>{
  const f=fixture(true);assert.equal((await f.run('test','read')).panel.playlistVolume,35);
  const state=await f.run('test','patch',{panel:{orderVolume:0,playlistVolume:0}});
  assert.equal(state.panel.orderVolume,0);assert.equal(state.panel.playlistVolume,0);assert.equal(state.source.orderVolume,50);
});
test('missing providers fail without creating a player',async()=>{
  const f=fixture();f.root.child=null;await assert.rejects(f.run('test','read'),/providers unavailable/);
});
test('exports only public track metadata for the chat action',async()=>{
  const f=fixture();f.player.state.currentTrack.track={title:'Starboy',platform:'youtube',externalId:'dMMUH_ZpbB0',privateToken:'never-export'};
  const state=await f.run('test','read');assert.equal(state.track.title,'Starboy');assert.equal(state.track.externalId,'dMMUH_ZpbB0');assert.equal('privateToken' in state.track,false);
});

test('the removed skip command does not change the queue',async()=>{
 const f=fixture();await assert.rejects(f.run('test','skipOrder'),/Unknown command/);
 assert.equal(f.player.state.currentTrack.id,'first');assert.equal(f.calls.length,0);
});

test('reports the current output category for accurate mute icons',async()=>{
 const f=fixture();assert.equal((await f.run('test','read')).isPlaylistTrack,false);
 f.player.state.currentTrack.playlist={id:'playlist'};assert.equal((await f.run('test','read')).isPlaylistTrack,true);
});

test('enqueue returns the order from history without interrupting another order',async()=>{
 const f=fixture();f.playback.isPlaying=true;const state=await f.run('test','enqueue',request);
 assert.equal(state.queuedRequestId,'request-1');assert.equal(f.player.state.currentTrack.id,'first');assert.equal(f.playback.isPlaying,true);
 assert.deepEqual(f.ordersProvider.orders,[f.order]);assert.equal(f.storage.has('ForwardTracks'),false);
 assert.deepEqual(f.calls.map(call=>call.method),['GET','POST']);
});
test('a redeemed order is not requeued on retry, even after consumption',async()=>{
 const f=fixture();
 await f.run('test','enqueue',request);f.ordersProvider.orders.length=0;
 await f.run('test','enqueue',request);
 assert.equal(f.ordersProvider.orders.length,0);assert.equal(f.calls.length,2);
});
test('an order already queued is left in place',async()=>{
 const f=fixture();f.ordersProvider.orders.push(f.order);
 await f.run('test','enqueue',request);
 assert.deepEqual(f.ordersProvider.orders,[f.order]);assert.equal(f.calls.length,1);
});
test('enqueue rejects an untrusted link and does not add a different redemption',async()=>{
 const f=fixture();await assert.rejects(f.run('test','enqueue',{...request,url:'https://evil.example/track'}),/ссылка/);assert.equal(f.calls.length,0);
 f.events[0].initiator.displayName='other';
 await assert.rejects(f.run('test','enqueue',request),/нет заказа/);
 assert.deepEqual(f.calls.map(call=>call.method),['GET']);
});
test('ambiguous matching orders do not change the queue',async()=>{
 const f=fixture();f.events.push({...f.events[0],id:'event-2',order:{...f.order,id:'second-match'}});
 await assert.rejects(f.run('test','enqueue',request),/несколько совпадающих заказов/);
 assert.equal(f.ordersProvider.orders.length,0);assert.equal(f.calls.length,1);
});
test('an empty queue starts the requested order over background playback',async()=>{
 const f=fixture();f.player.state.currentTrack.playlist={id:'background'};
 await f.run('test','enqueue',request);assert.equal(f.player.state.currentTrack,f.order);
});
