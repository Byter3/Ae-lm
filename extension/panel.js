(function () {
  'use strict';
  const el=id=>document.getElementById(id);
  let controller, began=0, rendered='', pendingId=null, connecting=false, connectEpoch=0, connectAbort=null, captureAdapter=null, connectionError='';
  let captureProjectToken=null, preferHouLogin=false, modelSelectionRequired=false;
  const expanded=new Set();
  function error(message) { el('error').textContent=message; el('error').hidden=!message; }
  function textBlock(parent,text) {
    // Model/history text never enters innerHTML, URLs, style attributes or executable markup.
    const pieces=String(text || '').split(/```[^\n]*\n([\s\S]*?)```/g);
    pieces.forEach((piece,index)=>{
      const node=document.createElement(index%2?'pre':'div'); node.className='text'; node.textContent=piece; parent.appendChild(node);
    });
  }
  function activity(receipt) {
    const box=document.createElement('details'); box.className='activity'; box.open=expanded.has(receipt.id);
    box.addEventListener('toggle',()=>{if(box.open) expanded.add(receipt.id); else expanded.delete(receipt.id);});
    const summary=document.createElement('summary'); summary.textContent=receipt.title;
    const partial=receipt.result&&receipt.result._aelmHost&&receipt.result._aelmHost.partial===true;
    const status=document.createElement('small'); status.textContent=receipt.status+(partial?' · partial output':'')+' · '+(receipt.kind==='script'?'Inspect exact script and result':'Inspect query and result'); summary.appendChild(status); box.appendChild(summary);
    const detail=document.createElement('div'); detail.className='detail';
    const code=document.createElement('pre'); code.textContent=receipt.source; detail.appendChild(code);
    if(receipt.result!==undefined){const result=document.createElement('pre');result.className='result';result.textContent=JSON.stringify(receipt.result,null,2);detail.appendChild(result);}
    if(receipt.kind==='capture'&&receipt.status==='completed'){
      const item=(controller.archive.visuals&&controller.archive.visuals.items||[]).find(i=>i.callId===receipt.id);
      if(item){try{const img=document.createElement('img');img.className='captured-image';img.alt='Captured visible AE region';img.src=controller.store.assets.dataUrl(item);detail.appendChild(img);}catch(ignore){const warning=document.createElement('p');warning.textContent='Captured image is missing or changed.';detail.appendChild(warning);}}
    }
    box.appendChild(detail); return box;
  }
  function renderReferences(state){
    const region=el('references');region.replaceChildren();el('imageHint').hidden=!state.references.length;
    state.references.forEach((ref,index)=>{
      const card=document.createElement('div');card.className='reference';
      try{const img=document.createElement('img');img.src=state.referenceUrl(ref);img.alt=ref.name;card.appendChild(img);}catch(ignore){card.appendChild(document.createTextNode('Missing image'));}
      const label=document.createElement('span');label.textContent=ref.name;card.appendChild(label);
      const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.title='Remove reference '+ref.name;remove.setAttribute('aria-label',remove.title);remove.disabled=state.busy;remove.onclick=()=>run(()=>state.setReferences(state.references.filter((_,i)=>i!==index)));card.appendChild(remove);region.appendChild(card);
    });
    if(state.references.length){const clear=document.createElement('button');clear.type='button';clear.textContent='Clear references';clear.disabled=state.busy;clear.onclick=()=>run(()=>state.setReferences([]));region.appendChild(clear);}
  }
  function render(state) {
    const projectToken=state.identity&&state.identity.projectToken;
    if(projectToken&&projectToken!==captureProjectToken){if(captureAdapter)captureAdapter.clearRegion();captureProjectToken=projectToken;}
    el('send').disabled=state.busy||connecting; el('retry').disabled=state.busy||connecting||!state.connection.token||!state.connection.model||!state.archive.messages.length;
    el('inspect').disabled=state.busy||connecting; el('connect').disabled=state.busy||connecting; el('model').disabled=state.busy||connecting;
    ['server','token','useHoulm','rememberLogin','forgetLogin'].forEach(id=>{el(id).disabled=state.busy||connecting;});
    el('autoRun').disabled=state.busy; el('maxCaptures').disabled=state.busy; el('maxCaptures').value=state.maxCaptures; el('progress').hidden=!state.busy;
    el('attach').disabled=state.busy||connecting;el('chooseView').disabled=state.busy||connecting||!captureAdapter;
    el('viewportAccess').checked=state.viewportAccess;el('viewportAccess').disabled=!captureAdapter;
    el('chooseView').title=captureAdapter&&captureAdapter.hasRegion()?'Manual region selected. Turn Viewport access off to reset automatic detection.':'Optional override: the sole visible Composition viewer is detected automatically.';
    renderReferences(state);
    if(state.busy&&!began){began=Date.now();el('elapsed').textContent='0:00';progress({phase:'preparing'});} if(!state.busy) began=0;
    el('history').textContent=state.store.path ? state.store.path.split(/[\\/]/).pop() : state.references.length||state.archive.visuals?'Unsaved · session images':'Unsaved · memory only';
    el('history').title=state.historyStatus;
    if(state.authenticationRequired){
      el('connection').textContent='Sign-in required';el('settings').hidden=false;el('settingsToggle').setAttribute('aria-expanded','true');
    }
    error(state.error||connectionError);
    pendingId=state.pending&&state.pending.id;
    el('review').hidden=!pendingId;
    if(pendingId){const r=state.archive.receipts.find(r=>r.id===pendingId);el('reviewTitle').textContent=r.title;el('reviewSource').textContent=r.source;el('reviewTarget').textContent=state.identity.projectPath||'Current unsaved project';}
    const activeReferenceIds=new Set(state.activeReferences().map(item=>item.id));
    const signature=JSON.stringify([state.archive.messages,state.archive.receipts,Array.from(activeReferenceIds)]);
    el('transcript').querySelectorAll('.reference-thumbs button').forEach(button=>{button.disabled=state.busy;});
    if(signature===rendered) return; rendered=signature;
    const transcript=el('transcript'); const previousTop=transcript.scrollTop; const nearEnd=transcript.scrollHeight-previousTop-transcript.clientHeight<100;
    transcript.replaceChildren();
    if(!state.archive.messages.length){const welcome=document.createElement('div');welcome.className='welcome';const title=document.createElement('h1');title.textContent='Work with your composition.';const description=document.createElement('p');description.textContent='Start with Inspect for a local read, or connect to your studio in Settings.';welcome.appendChild(title);welcome.appendChild(description);transcript.appendChild(welcome);return;}
    const shown=state.archive.messages.slice(-250);
    if(shown.length<state.archive.messages.length){const n=document.createElement('p');n.className='muted';n.textContent='Showing recent messages. The full conversation remains in the project JSON.';transcript.appendChild(n);}
    let userTurn=state.archive.messages.slice(0,state.archive.messages.length-shown.length).filter(m=>m.role==='user').length;
    shown.forEach(message=>{
      if(message.role==='user')userTurn++;
      if(message.role==='tool') return;
      if(message.content){const box=document.createElement('article');box.className='message '+message.role;const name=document.createElement('div');name.className='speaker';name.textContent=message.role==='user'?'You':'Ae-lm';box.appendChild(name);textBlock(box,message.content);
        if(message.role==='user'){
          const refs=(state.archive.visuals&&state.archive.visuals.items||[]).filter(i=>i.kind==='reference'&&i.userTurn===userTurn);
          if(refs.length){const thumbs=document.createElement('div');thumbs.className='reference-thumbs';refs.forEach(item=>{try{const img=document.createElement('img');img.src=state.store.assets.dataUrl(item);img.alt=item.name;img.title=item.name;thumbs.appendChild(img);}catch(ignore){const label=document.createElement('span');label.textContent=item.name+' (image unavailable)';thumbs.appendChild(label);}});const reuse=document.createElement('button');reuse.type='button';reuse.textContent='Reuse references';reuse.disabled=state.busy;reuse.onclick=()=>run(()=>state.setReferences(refs.map(item=>({item,name:item.name,mime:item.mime}))));thumbs.appendChild(reuse);if(refs.every(item=>activeReferenceIds.has(item.id))){const stop=document.createElement('button');stop.type='button';stop.textContent='Stop using references';stop.title='Stop sending these images in follow-up messages. Keep their thumbnails in this conversation.';stop.disabled=state.busy;stop.onclick=()=>run(()=>state.clearActiveReferences());thumbs.appendChild(stop);}box.appendChild(thumbs);}
        }
        transcript.appendChild(box);}
      (message.tool_calls||[]).forEach(call=>{const r=state.archive.receipts.find(r=>r.id===call.id);if(r) transcript.appendChild(activity(r));});
    });
    transcript.scrollTop=nearEnd?transcript.scrollHeight:previousTop;
  }
  function progress(p) {
    const names={preparing:'Preparing…',connecting:'Connecting…',uploaded:'Waiting for server…',headers:'Receiving response…',receiving:'Receiving response…',model:'Thinking…',approval:'Review needed',host:'Working in After Effects…',capture:'Capturing visible view…',stopping:'Stopping…'};
    el('phase').textContent=names[p.phase]||'Working…';
    el('progressDetail').textContent=p.detail || ({preparing:'Checking the current project and preparing the request.',connecting:'Connecting to your configured studio service.',uploaded:'Request uploaded. Waiting for response data.',headers:'The server responded.',receiving:'Receiving model output. Commands run only after a complete validated response.'}[p.phase]) || '';
  }
  async function run(fn){try{await fn();}catch(e){error(e.message||'Operation failed.');}}
  try {
    if(!window.__adobe_cep__) throw new Error('Open this panel from After Effects → Window → Extensions → Ae-lm Assistant.');
    const nodeRequire=window.cep_node ? window.cep_node.require : window.require;
    if(!nodeRequire) throw new Error('The AE panel runtime did not enable Node integration. Reinstall the complete extension folder.');
    const path=nodeRequire('path'), fs=nodeRequire('fs');
    let root=decodeURI(window.__adobe_cep__.getSystemPath('extension')).replace(/^file:\/\/\//,'');
    if(!/^[A-Za-z]:/.test(root)&&root[0]!=='/') root='/'+root;
    const {Bridge}=nodeRequire(path.join(root,'lib','bridge.js'));
    const {HistoryStore}=nodeRequire(path.join(root,'lib','history.js'));
    const {Controller}=nodeRequire(path.join(root,'lib','controller.js'));
    const {createImageInput}=nodeRequire(path.join(root,'lib','image-input.js'));
    const imageInput=createImageInput(window);
    const captureModule=path.join(root,'lib','visible-capture.js');
    if(fs.existsSync(captureModule)){
      const {createVisibleCapture}=nodeRequire(captureModule);
      captureAdapter=createVisibleCapture({helperPath:path.join(root,'capture','visible-capture.ps1')});
    }
    const transport=nodeRequire(path.join(root,'lib','transport.js'));
    const sharedSettings=nodeRequire(path.join(root,'lib','settings.js'));
    const initial=sharedSettings.readSettings();
    let prefs={baseUrl:initial.baseUrl,model:initial.model,rememberLogin:initial.rememberLogin!==false,maxCaptures:Number.isInteger(initial.maxCaptures)&&initial.maxCaptures>=1&&initial.maxCaptures<=50?initial.maxCaptures:12}, houlm=initial.houlm;
    el('server').value=prefs.baseUrl;
    el('rememberLogin').checked=prefs.rememberLogin;
    function matchingHouServer(){try{return houlm&&transport.normalizeBaseUrl(el('server').value.trim())===houlm.baseUrl;}catch(ignore){return false;}}
    function connectionHint(){
      el('connectionHint').textContent=el('rememberLogin').checked
        ? 'Saved logins reconnect automatically. Use an Open WebUI API key for a lasting login; session tokens can expire.'
        : 'Session only. Saved logins will not be loaded automatically.';
      el('token').placeholder=el('rememberLogin').checked?'Use saved login'+(matchingHouServer()?' (Ae-lm or Hou-lm)':''):'';
    }
    function savePreferences(){
      try{sharedSettings.saveSettings(prefs);return true;}
      catch(ignore){connectionError='Could not save connection preferences. Changes may not survive a panel restart.';return false;}
    }
    connectionHint();
    // Connection preferences and the visual-check limit are local settings.
    // Tokens use separate Windows-protected storage. Capture permission,
    // approvals and Auto-run never persist here.
    const bridge=new Bridge({evalScript:(source,callback)=>window.__adobe_cep__.evalScript(source,callback)});
    controller=new Controller({bridge,store:new HistoryStore(),maxCaptures:prefs.maxCaptures,captureView:captureAdapter?async options=>imageInput.capture(await captureAdapter.capture(options)):null,onChange:render,onProgress:progress});
    window.addEventListener('beforeunload',()=>{connectEpoch++;if(connectAbort)connectAbort.abort();controller.stop();controller.viewportAccess=false;if(captureAdapter)captureAdapter.clearRegion();controller.connection.token='';el('token').value='';});
    try{const host=JSON.parse(window.__adobe_cep__.getHostEnvironment());const skin=host.appSkinInfo;
      if(skin&&skin.baseFontSize>=11) document.documentElement.style.fontSize=Math.min(skin.baseFontSize,18)+'px';
      if(skin&&skin.baseFontFamily) document.documentElement.style.fontFamily=skin.baseFontFamily+', Arial, sans-serif';
    }catch(ignore){}
    el('settingsToggle').onclick=()=>{el('settings').hidden=!el('settings').hidden;el('settingsToggle').setAttribute('aria-expanded',String(!el('settings').hidden));};
    function disconnect(){
      preferHouLogin=false;modelSelectionRequired=false;
      connectEpoch++;if(connectAbort)connectAbort.abort();connectAbort=null;connecting=false;connectionError='';
      controller.connection={baseUrl:'',token:'',model:''};el('connection').textContent='Not connected';
      controller.authenticationRequired=false;
      const option=document.createElement('option');option.value='';option.textContent='Connect to choose a model';el('model').replaceChildren(option);
      connectionHint();render(controller);
    }
    el('server').oninput=()=>{if(controller.busy)return;el('token').value='';disconnect();};
    el('token').oninput=()=>{if(!controller.busy)disconnect();};
    el('useHoulm').onclick=()=>{
      if(controller.busy||connecting)return;
      houlm=sharedSettings.readSettings().houlm;
      if(!houlm){error('No valid Hou-lm connection settings were found for this Windows user. Enter the connection here.');return;}
      prefs={baseUrl:houlm.baseUrl,model:houlm.model,maxCaptures:controller.maxCaptures,rememberLogin:el('rememberLogin').checked};el('server').value=prefs.baseUrl;el('token').value='';
      disconnect();preferHouLogin=true;error('');
      el('connectionHint').textContent='Ready to use Hou-lm’s saved login. Click Connect to load its models.';
    };
    el('rememberLogin').onchange=()=>run(async()=>{
      if(controller.busy||connecting)return;
      prefs.rememberLogin=el('rememberLogin').checked;
      connectionError='';connectionHint();
      const saved=savePreferences();
      if(!prefs.rememberLogin){
        const baseUrl=el('server').value.trim();
        if(baseUrl)try{sharedSettings.forgetToken(baseUrl);}catch(e){connectionError=e.message;}
      }else if(saved&&controller.connection.token){
        connecting=true;render(controller);
        try{await sharedSettings.saveToken(controller.connection.baseUrl,controller.connection.token);}
        catch(ignore){connectionError='Connected for this session, but the login could not be saved securely. Try Connect again.';}
        finally{connecting=false;}
      }
      render(controller);
    });
    el('forgetLogin').onclick=()=>run(()=>{
      if(controller.busy||connecting)return;
      const baseUrl=transport.normalizeBaseUrl(el('server').value.trim());
      sharedSettings.forgetToken(baseUrl);
      el('rememberLogin').checked=false;prefs.rememberLogin=false;
      el('token').value='';disconnect();savePreferences();
      el('connectionHint').textContent='Ae-lm login forgotten. Hou-lm storage is unchanged; automatic login is off.';
      el('settings').hidden=false;el('settingsToggle').setAttribute('aria-expanded','true');render(controller);
    });
    let automaticConnectAttempted=false;
    async function connect(automatic=false){
      if(connecting||controller.busy)return;
      if(automatic){
        if(automaticConnectAttempted)return;
        automaticConnectAttempted=true;
        if(!prefs.baseUrl||!prefs.rememberLogin)return;
      }
      const previous=controller.connection, useHou=preferHouLogin;preferHouLogin=false;
      connectionError='';connecting=true;const epoch=++connectEpoch;const abort=new AbortController();connectAbort=abort;
      controller.connection={baseUrl:'',token:'',model:''};controller.authenticationRequired=false;render(controller);
      el('connection').textContent=automatic?'Connecting with saved login…':'Connecting…';error('');
      try{
        const baseUrl=transport.normalizeBaseUrl(el('server').value.trim());
        let token=(!automatic&&el('token').value.trim())||(!useHou&&previous.baseUrl===baseUrl?previous.token:'');
        let loadedOwn=false;
        if(!token&&useHou&&matchingHouServer())token=await sharedSettings.loadHouToken(houlm,baseUrl);
        if(epoch!==connectEpoch)return;
        if(!token&&!useHou&&el('rememberLogin').checked){token=await sharedSettings.loadToken(baseUrl);loadedOwn=!!token;}
        if(epoch!==connectEpoch)return;
        if(!token&&!useHou&&el('rememberLogin').checked&&matchingHouServer())token=await sharedSettings.loadHouToken(houlm,baseUrl);
        if(epoch!==connectEpoch)return;
        if(!token){
          if(automatic){
            el('connection').textContent='Not connected';
            el('settings').hidden=false;el('settingsToggle').setAttribute('aria-expanded','true');
            el('connectionHint').textContent='No saved login is available. Enter your Open WebUI API key to connect.';
            return;
          }
          throw new Error('No login is available for this server. Enter your Open WebUI API key.');
        }
        const models=await transport.listModels({baseUrl,token,signal:abort.signal});
        if(epoch!==connectEpoch)return;
        if(!models.length)throw new Error('This account returned no models.');
        el('model').replaceChildren();models.forEach(model=>{const option=document.createElement('option');option.value=model.id;option.textContent=model.name||model.id;el('model').appendChild(option);});
        const preferred=baseUrl===prefs.baseUrl?prefs.model:'';
        modelSelectionRequired=!!(preferred&&!models.some(m=>m.id===preferred));
        if(modelSelectionRequired){
          const option=document.createElement('option');option.value='';option.textContent='Choose a model — saved model unavailable';el('model').prepend(option);el('model').value='';
        }else if(preferred)el('model').value=preferred;
        controller.configure({baseUrl,token,model:el('model').value});
        prefs={baseUrl,model:el('model').value||preferred,maxCaptures:controller.maxCaptures,rememberLogin:el('rememberLogin').checked};
        const preferencesSaved=savePreferences();
        if(prefs.rememberLogin&&preferencesSaved&&!loadedOwn){
          try{await sharedSettings.saveToken(baseUrl,token,{signal:abort.signal});}
          catch(ignore){connectionError='Connected for this session, but the login could not be saved securely. Try Connect again.';}
        }
        if(epoch!==connectEpoch)return;
        if(modelSelectionRequired&&!connectionError)connectionError='Your saved model is unavailable. Choose a model before sending.';
        el('token').value='';connectionHint();
        el('connection').textContent='Connected';el('settings').hidden=!!(!connectionError);el('settingsToggle').setAttribute('aria-expanded',String(!!connectionError));
      }catch(e){
        if(epoch!==connectEpoch)return;
        connectionError=e.code==='http_401'?'Sign-in was rejected or expired. Enter a current Open WebUI API key.':e.message||'Connection failed.';
        el('connection').textContent='Connection failed';
        el('settings').hidden=false;el('settingsToggle').setAttribute('aria-expanded','true');
      }finally{if(epoch===connectEpoch){connecting=false;connectAbort=null;render(controller);}}
    }
    el('connect').onclick=()=>run(()=>connect());
    el('model').onchange=()=>{if(controller.busy||connecting)return;controller.connection.model=el('model').value;if(el('model').value){prefs.model=el('model').value;if(modelSelectionRequired){modelSelectionRequired=false;if(connectionError==='Your saved model is unavailable. Choose a model before sending.')connectionError='';}}savePreferences();render(controller);};
    el('maxCaptures').onchange=()=>run(()=>{
      if(controller.busy)return;
      const value=Number(el('maxCaptures').value);
      if(!Number.isInteger(value)||value<1||value>50){el('maxCaptures').value=controller.maxCaptures;throw new Error('Choose a whole number from 1 to 50 for visual checks per task.');}
      controller.setMaxCaptures(value);prefs.maxCaptures=value;
      savePreferences();render(controller);
    });
    el('autoRun').onchange=()=>{controller.autoRun=el('autoRun').checked;};
    el('viewportAccess').onchange=()=>{controller.viewportAccess=!!(el('viewportAccess').checked&&captureAdapter);if(!controller.viewportAccess&&captureAdapter)captureAdapter.clearRegion();render(controller);};
    el('chooseView').onclick=()=>run(async()=>{
      if(controller.busy||!captureAdapter)return;
      controller.viewportAccess=false;render(controller);
      await captureAdapter.selectRegion();render(controller);el('viewportAccess').focus();
    });
    async function attachFiles(files){
      if(controller.busy||connecting)return;
      const chosen=Array.from(files||[]);if(!chosen.length)return;
      if(controller.references.length+chosen.length>3)throw new Error('Attach at most three reference images. Remove a reference before adding another.');
      const prepared=[];for(const file of chosen)prepared.push(await imageInput.file(file));
      await controller.setReferences(controller.references.concat(prepared));error('');
    }
    el('attach').onclick=()=>el('imageFiles').click();
    el('imageFiles').onchange=()=>run(async()=>{try{await attachFiles(el('imageFiles').files);}finally{el('imageFiles').value='';}});
    el('composer').addEventListener('dragover',event=>{if(event.dataTransfer&&Array.from(event.dataTransfer.types||[]).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect='copy';}});
    el('composer').addEventListener('drop',event=>{if(event.dataTransfer&&event.dataTransfer.files.length){event.preventDefault();run(()=>attachFiles(event.dataTransfer.files));}});
    el('prompt').addEventListener('paste',event=>{const files=Array.from(event.clipboardData&&event.clipboardData.items||[]).filter(item=>item.kind==='file').map(item=>item.getAsFile());if(files.length){event.preventDefault();run(()=>attachFiles(files));}});
    el('inspect').onclick=()=>run(()=>controller.inspectLocal());
    el('composer').onsubmit=event=>{event.preventDefault();const text=el('prompt').value;if(text.trim()&&!controller.busy&&!connecting){if(!controller.connection.token){el('settings').hidden=false;el('settingsToggle').setAttribute('aria-expanded','true');error('Connect to your studio in Settings first. Your draft has been kept.');return;}if(!controller.connection.model){error('Choose a model before sending. Your draft has been kept.');el('model').focus();return;}run(()=>controller.send(text,()=>{if(el('prompt').value===text)el('prompt').value='';}));}};
    el('prompt').onkeydown=event=>{if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();el('composer').requestSubmit();}};
    el('retry').onclick=()=>run(()=>controller.retry());el('stop').onclick=()=>controller.stop();
    el('approve').onclick=()=>controller.decide(pendingId,true);el('reject').onclick=()=>controller.decide(pendingId,false);
    el('settings').hidden=false;el('settingsToggle').setAttribute('aria-expanded','true');
    // Connection startup does not depend on the AE host identity read succeeding.
    run(()=>connect(true));
    run(()=>controller.syncProject());
    setInterval(()=>{if(began){const seconds=Math.floor((Date.now()-began)/1000);el('elapsed').textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');}},500);
    // Detect Save As and project switches without inspecting layers or triggering evaluation.
    setInterval(()=>{if(!controller.busy&&!connecting)run(()=>controller.syncProject());},5000);
  } catch(e){error(e.message);el('settings').hidden=false;el('send').disabled=true;el('inspect').disabled=true;}
})();
