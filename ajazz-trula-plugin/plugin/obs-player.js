async function(token,command,patch) {
  if(location.origin!=='https://trula.io' || !location.pathname.startsWith('/cp/') || new URL(location.href).searchParams.get('token')!==token) throw Error('Wrong panel');
  // Read current provider values from the mounted React tree, never create a second root/player.
  function contexts() {
    let root;
    for(const node of document.querySelectorAll('body *')) {
      const key=Object.keys(node).find(k=>k.startsWith('__reactContainer$'));
      if(key) { const fiber=node[key]; root=fiber.stateNode?.current || fiber; break; }
    }
    if(!root) throw Error('React root unavailable');
    let player, playback, settings, settingsProvider, queryClient, trackControls, ordersProvider;
    const stack=[root], seen=new Set();
    while(stack.length) {
      const fiber=stack.pop(); if(!fiber || seen.has(fiber)) continue; seen.add(fiber);
      const v=fiber.memoizedProps?.value;
      if(v?.settings?.panel && v?.settings?.source) {settings=v.settings;settingsProvider=v;}
      if(v && typeof v.getQueryCache==='function' && typeof v.invalidateQueries==='function') queryClient=v;
      if(v && typeof v.dispatch==='function' && v.state && 'currentTrack' in v.state && typeof v.setNextTrack==='function') player=v;
      if(v && typeof v.setCurrentTrack==='function' && typeof v.receivedTrack==='function') trackControls=v;
      if(v && Array.isArray(v.orders) && typeof v.fetchNextPage==='function') ordersProvider=v;
      // Trula keeps playback in useSyncExternalStore, separate from its player context.
      for(let hook=fiber.memoizedState, n=0;hook && n<100;hook=hook.next,n++) {
        const snapshot=hook.memoizedState;
        if(snapshot && typeof snapshot.isPlaying==='boolean' && typeof snapshot.isStarted==='boolean' && typeof snapshot.startTime==='number') playback=snapshot;
      }
      if(fiber.child) stack.push(fiber.child);
      if(fiber.sibling) stack.push(fiber.sibling);
    }
    if(!player || !playback || !settings || !queryClient) throw Error('Player providers unavailable');
    return {player,playback,settings,settingsProvider,queryClient,trackControls,ordersProvider};
  }
  const initial=contexts();
  const before=initial.player.state.currentTrack?.id;
  let expected,queuedRequestId=null;
  async function enqueue(request) {
    const redeemedAt=Date.parse(request?.redeemedAt), user=request?.user?.toLowerCase();
    if(!request || !/^[A-Za-z0-9-]{1,100}$/.test(request.requestId) || !user || !Number.isFinite(redeemedAt))throw Error('Некорректная заявка.');
    const input=new URL(request.url), host=input.hostname;
    let externalId='',platform='';
    if(input.protocol!=='https:' || input.username || input.password || input.port)throw Error('Неподдерживаемая ссылка.');
    if(host==='youtu.be'){externalId=input.pathname.slice(1);platform='youtube';}
    else if(host==='vk.com'){const m=input.pathname.match(/^\/video(-?[0-9]+_[0-9]+)$/);if(m){externalId=m[1];platform='vk';}}
    if((platform==='youtube' && !/^[A-Za-z0-9_-]{11}$/.test(externalId)) || !platform)throw Error('Неподдерживаемая ссылка.');
    const receiptsKey='AjazzTrulaAcceptedRequests.v1';
    let receipts;
    try {receipts=JSON.parse(localStorage.getItem(receiptsKey))??[];}catch {throw Error('Не удалось прочитать историю добавленных заявок.');}
    if(!Array.isArray(receipts))throw Error('Не удалось прочитать историю добавленных заявок.');
    if(receipts.includes(request.requestId))return request.requestId;
    if(!initial.ordersProvider || !initial.trackControls)throw Error('Очередь заказов Trula пока недоступна.');

    // The panel can requeue an existing order by ID. Match the Twitch redemption to its event.
    const matches=new Set(), cursors=new Set(), pageSize=50, timeTolerance=60000;
    const eventTime=value=>Date.parse(typeof value==='string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)?value.replace(' ','T')+'Z':value);
    const signal=AbortSignal.timeout(3500);
    let cursor;
    do {
      const query=new URLSearchParams({limit:pageSize,donates:false,redemptions:true});
      if(cursor)query.set('before',cursor);
      const response=await fetch('/api/v1/widget/panel/events?'+query,{headers:{token},signal});
      if(!response.ok)throw Error('Не удалось прочитать историю заявок Trula.');
      const {data:events}=await response.json();
      if(!Array.isArray(events))throw Error('Не удалось прочитать историю заявок Trula.');
      for(const item of events) {
        const track=item.order?.track;
        if(item.type==='redemption' && item.initiator?.platform==='twitch' &&
           item.initiator.displayName?.toLowerCase()===user &&
           Math.abs(eventTime(item.createDttm)-redeemedAt)<=timeTolerance &&
           track?.platform===platform && String(track.externalId)===externalId && item.order.id) {
          matches.add(String(item.order.id));
        }
      }
      if(events.length<pageSize)break;
      const last=events[events.length-1];
      if(eventTime(last.createDttm)<redeemedAt-timeTolerance)break;
      cursor=last.id;
      if(!cursor || cursors.has(cursor))throw Error('Не удалось прочитать историю заявок Trula.');
      cursors.add(cursor);
    } while(matches.size<2);
    if(matches.size===0)throw Error('В истории Trula нет заказа для этой заявки.');
    if(matches.size!==1)throw Error('В истории Trula несколько совпадающих заказов для этой заявки.');
    const [orderId]=matches;
    const current=contexts();
    if(!current.ordersProvider || !current.trackControls)throw Error('Очередь заказов Trula пока недоступна.');
    const isOrder=track=>track && !track.playlist;
    const isRequestedOrder=track=>isOrder(track) && String(track.id)===orderId;
    const orders=current.ordersProvider.orders;
    const canStart=!isOrder(current.trackControls.currentTrack) && !orders.some(order=>String(order.id)!==orderId);
    if(!isRequestedOrder(current.trackControls.currentTrack) && !orders.some(isRequestedOrder)) {
      const response=await fetch('/api/v1/widget/panel/orders/actions/add',{
        method:'POST',headers:{token,'Content-Type':'application/json'},body:JSON.stringify({orderId}),signal
      });
      if(!response.ok)throw Error('Trula не подтвердила добавление заказа.');
    }
    localStorage.setItem(receiptsKey,JSON.stringify([...receipts,request.requestId].slice(-1000)));
    if(canStart) {
      // Wait for the panel's native queue update and recheck in case an older order started meanwhile.
      for(let i=0;i<20;i++) {
        const {trackControls,ordersProvider}=contexts();
        if(!trackControls || !ordersProvider || isOrder(trackControls.currentTrack))break;
        const [first]=ordersProvider.orders;
        if(first) {
          if(isRequestedOrder(first))trackControls.setCurrentTrack(first);
          break;
        }
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }
    return request.requestId;
  }
  if(command==='enqueue') queuedRequestId=await enqueue(patch);
  else if(command==='patch') {
    const response=await fetch('/api/v1/widget/panel/',{method:'PATCH',headers:{token,'Content-Type':'application/json'},body:JSON.stringify(patch)});
    if(!response.ok) throw Error('Settings rejected');
    // Manual volume sliders leave an optimistic overlay over the query data.
    // Drop it after a successful save so it cannot mask the confirmed server values.
    if(typeof initial.settingsProvider.setPatch==='function') initial.settingsProvider.setPatch(undefined);
    const queries=initial.queryClient.getQueryCache().getAll().filter(q=>q.state.data?.panel && q.state.data?.source);
    if(queries.length!==1) throw Error('Settings query unavailable');
    await initial.queryClient.invalidateQueries({queryKey:queries[0].queryKey,exact:true});
  } else if(command==='togglePlay') {
    if(!initial.player.state.currentTrack) throw Error('No track');
    expected=!initial.playback.isPlaying;
    initial.player.dispatch({type:expected?'PLAY':'PAUSE'});
  } else if(command==='nextTrack') initial.player.setNextTrack();
  else if(command==='prevTrack') initial.player.setPrevTrack();
  else if(command!=='read') throw Error('Unknown command');
  for(let i=0;i<40;i++) {
    const {player,playback,settings}=contexts();
    const applied=command==='patch' ? Object.entries(patch).every(([section,fields])=>Object.entries(fields).every(([key,v])=>settings[section]?.[key]===v)) : expected!==undefined ? playback.isPlaying===expected : player.state.currentTrack?.id!==before;
    if(command==='read' || queuedRequestId || applied) {
      const track=player.state.currentTrack?.track;
      return {...settings,queuedRequestId,playing:playback.isPlaying,hasTrack:!!player.state.currentTrack,isPlaylistTrack:!!player.state.currentTrack?.playlist,track:track?{title:track.title,platform:track.platform,externalId:track.externalId}:null};
    }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Command not confirmed');
}
