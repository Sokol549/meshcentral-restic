'use strict';
const {build,validate}=require('./builder');
const vk=require('./vk-prefix');
const fs=require('fs'), path=require('path'), crypto=require('crypto'), http=require('http'), https=require('https');
const vault=require('./vault').createVault();
module.exports=function(parent){
 const obj={}; const jobs=new WeakMap();
 const settingsFields=['S3Endpoint','S3Region','S3Bucket','S3Prefix','S3AccessKeyId','S3SecretAccessKey','SourcePath','UploadLimitKbps','MinFreeHddGb','RetentionFullCount','RetentionIncrementalCount','VaultClientId','VaultClientSecret','VaultServerUrl','VaultAccountEmail','VaultFolderName','MailEnabled','MailServer','MailPort','MailUseSsl','MailUsername','MailPassword','MailFrom','MailTo','ControlUrl','ControlEnrollKey'];
 const verified=new WeakMap(),pending=new WeakSet();
 obj.exports=['onWebUIStartupEnd','onDeviceRefreshEnd','onPackageChunk','onSettings','onVault'];
 obj.serveraction=function(cmd,client){
  if(!client || !client.user || ![0xffffffff,-1].includes(client.user.siteadmin)) { if(client && client.send) client.send({action:'plugin',plugin:'restic',method:(cmd.pluginaction==='loadSettings'||cmd.pluginaction==='saveSettings')?'onSettings':(['unlockVault','saveVault','findVault'].includes(cmd.pluginaction))?'onVault':'onPackageChunk',error:'Требуются полные права администратора MeshCentral.'}); return; }
  const reply=(m)=>client.send(Object.assign({action:'plugin',plugin:'restic',method:'onPackageChunk'},m));
  const settingsReply=(m)=>client.send(Object.assign({action:'plugin',plugin:'restic',method:'onSettings'},m));
  const vaultReply=(m)=>client.send(Object.assign({action:'plugin',plugin:'restic',method:'onVault'},m));
  try {
   if(cmd.pluginaction==='unlockVault'||cmd.pluginaction==='saveVault'||cmd.pluginaction==='findVault'){
    if(pending.has(client))throw Error('Another vault request is in progress');pending.add(client);
    if(cmd.pluginaction==='unlockVault'){
     verified.delete(client);vault.unlock(client,{id:cmd.clientId,secret:cmd.clientSecret,serverUrl:cmd.serverUrl,accountEmail:cmd.accountEmail,folderName:cmd.folderName},cmd.master).then(()=>vaultReply({unlocked:true})).catch(e=>vaultReply({error:e.message})).finally(()=>pending.delete(client));
    }else if(cmd.pluginaction==='findVault'){
     const id=cmd.id,requestId=cmd.requestId;vault.find(client,id).then(password=>vaultReply({lookup:true,id,requestId,found:password!==null,password})).catch(e=>vaultReply({error:e.message,lookup:true,id,requestId})).finally(()=>pending.delete(client));
    }else{
     verified.delete(client);const id=cmd.id,password=cmd.password;vault.save(client,id,password).then(()=>{verified.set(client,crypto.createHash('sha256').update(JSON.stringify([id,password])).digest('hex'));vaultReply({saved:true});}).catch(e=>vaultReply({error:e.message})).finally(()=>pending.delete(client));
    }
   } else if(cmd.pluginaction==='loadSettings'||cmd.pluginaction==='saveSettings'){
    const server=parent.parent||parent.meshServer;
    if(!server||!server.datapath||!client.user._id)throw Error('Settings storage is unavailable');
    const directory=path.join(server.datapath,'restic-settings');
    const filename=path.join(directory,crypto.createHash('sha256').update(client.user._id).digest('hex')+'.json');
    if(cmd.pluginaction==='loadSettings'){
     let values={};try{values=JSON.parse(fs.readFileSync(filename,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
     const filtered={};for(const key of settingsFields)if(typeof values[key]==='string')filtered[key]=values[key];
     if(Object.prototype.hasOwnProperty.call(values,'User')||Object.prototype.hasOwnProperty.call(values,'Password')){const temporary=path.join(directory,crypto.randomBytes(16).toString('hex')+'.tmp');try{fs.writeFileSync(temporary,JSON.stringify(filtered),{mode:0o600,flag:'wx'});fs.renameSync(temporary,filename);}finally{try{fs.unlinkSync(temporary);}catch(e){}}}
     settingsReply({settings:filtered});
    }else{
     if(!cmd.settings||typeof cmd.settings!=='object')throw Error('Invalid settings');
     const values={};for(const key of settingsFields){const value=cmd.settings[key];if(value===undefined&&key.startsWith('Mail'))continue;if(typeof value!=='string'||value.length>4096)throw Error('Invalid settings');values[key]=value;}
     fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.chmodSync(directory,0o700);
     const temporary=path.join(directory,crypto.randomBytes(16).toString('hex')+'.tmp');
     try{fs.writeFileSync(temporary,JSON.stringify(values),{mode:0o600,flag:'wx'});fs.renameSync(temporary,filename);}finally{try{fs.unlinkSync(temporary);}catch(e){}}
     settingsReply({saved:true,automatic:cmd.automatic===true});
    }
   } else if(cmd.pluginaction==='inspectPending'){
    const server=parent.parent||parent.meshServer;
    if(!server||!server.datapath||!cmd.config||typeof cmd.requestId!=='string'||cmd.requestId.length>100)throw Error('Invalid inspection request');
    settingsReply({inspection:vk.inspectPending(cmd.config,server.datapath),requestId:cmd.requestId});
   } else if(cmd.pluginaction==='archivePending'){
    const server=parent.parent||parent.meshServer;
    if(!server||!server.datapath||!cmd.config||typeof cmd.requestId!=='string'||cmd.requestId.length>100)throw Error('Invalid recovery request');
    vk.archivePending(cmd.config,server.datapath,cmd.expectedModifiedAt).then(result=>settingsReply({recovery:result,requestId:cmd.requestId})).catch(e=>settingsReply({error:e.message,requestId:cmd.requestId}));
   } else if(cmd.pluginaction==='build'){
    if(!cmd.config||verified.get(client)!==crypto.createHash('sha256').update(JSON.stringify([cmd.config.User,cmd.config.Password])).digest('hex'))throw Error('Сначала сохраните пароль этой точки в Vaultwarden');
    if(jobs.has(client)) throw Error('Сборка уже выполняется.');
    if(pending.has(client))throw Error('Другая операция ещё выполняется');
    const server=parent.parent||parent.meshServer;if(!server||!server.datapath)throw Error('Хранилище ключей недоступно');
    validate(cmd.config);vk.makeRequest(cmd.config);pending.add(client);
    vk.provision(cmd.config,server.datapath).then(key=>{
     const scoped={...cmd.config,S3AccessKeyId:key.accessKey,S3SecretAccessKey:key.secretKey};
     const data=build(scoped);const item={data:data,offset:0,expires:Date.now()+300000};jobs.set(client,item);
     const timer=setTimeout(()=>{if(jobs.get(client)===item)jobs.delete(client);},300000);if(timer.unref)timer.unref();reply({ready:true,size:data.length});
    }).catch(e=>reply({error:e.message})).finally(()=>pending.delete(client));
   } else if(cmd.pluginaction==='next'){
    const item=jobs.get(client); if(!item || Date.now()>item.expires){jobs.delete(client); throw Error('Время получения пакета истекло.');}
    const part=item.data.subarray(item.offset,item.offset+196608); item.offset+=part.length; const done=item.offset===item.data.length;
    reply({data:part.toString('base64'),offset:item.offset,total:item.data.length,done:done}); if(done) jobs.delete(client);
   } else if(cmd.pluginaction==='fetchAgentInstaller'){
    if(jobs.has(client))throw Error('Операция уже выполняется.');
    const id=typeof cmd.id==='string'?cmd.id.trim():'';
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)||id.endsWith('.'))throw Error('Некорректный идентификатор точки.');
    const rawUrl=typeof cmd.controlUrl==='string'?cmd.controlUrl.trim():'';
    if(!rawUrl)throw Error('Укажите адрес панели управления.');
    const parsed=new URL(rawUrl);
    if(parsed.protocol!=='https:'&&parsed.protocol!=='http:')throw Error('Некорректный адрес сервера управления.');
    const enrollKey=typeof cmd.enrollKey==='string'?cmd.enrollKey.trim():'';
    if(!enrollKey)throw Error('Укажите ключ интеграции (ControlEnrollKey).');
    const targetUrl=new URL('/api/agents/'+encodeURIComponent(id)+'/installer',parsed);
    const transport=targetUrl.protocol==='https:'?https:http;
    pending.add(client);
    const req=transport.request(targetUrl,{method:'POST',headers:{'X-Enroll-Key':enrollKey}},res=>{
     const chunks=[];
     res.on('data',c=>chunks.push(c));
     res.on('end',()=>{
      pending.delete(client);
      const body=Buffer.concat(chunks);
      if(res.statusCode!==200){
       let msg='HTTP '+res.statusCode;
       try{const j=JSON.parse(body.toString('utf8'));if(j&&j.error)msg=j.error;}catch(e){}
       reply({error:'Сервер управления: '+msg});return;
      }
      const item={data:body,offset:0,expires:Date.now()+300000};
      jobs.set(client,item);
      const timer=setTimeout(()=>{if(jobs.get(client)===item)jobs.delete(client);},300000);
      if(timer.unref)timer.unref();
      reply({ready:true,size:body.length});
     });
    });
    req.on('error',e=>{pending.delete(client);reply({error:'Ошибка связи с сервером управления: '+e.message});});
    req.setTimeout(30000,()=>{req.destroy(new Error('Таймаут запроса к серверу управления'));});
    req.end();
   } else if(cmd.pluginaction==='cancel'){jobs.delete(client);}
  }catch(e){if(cmd.pluginaction==='loadSettings'||cmd.pluginaction==='saveSettings'||cmd.pluginaction==='inspectPending'||cmd.pluginaction==='archivePending')settingsReply({error:e.message,requestId:cmd.requestId});else if(['unlockVault','saveVault','findVault'].includes(cmd.pluginaction))vaultReply({error:e.message,lookup:cmd.pluginaction==='findVault',id:cmd.id,requestId:cmd.requestId});else{jobs.delete(client);reply({error:e.message});}}
 };
 obj.onWebUIStartupEnd=function(){
  if(window.ResticPlugin)return;
  var uiVersion='0.7.10';
  var style=document.createElement('style');style.id='restic-ui-style';style.textContent=`
   .restic-primary,#restic-overlay .restic-primary{background:#1769f5;color:#fff;border:1px solid #1769f5;border-radius:3px;padding:7px 12px;cursor:pointer;font:inherit}
   .restic-primary:hover,#restic-overlay .restic-primary:hover{background:#0758d8}
   #restic-overlay{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(14,25,43,.58);box-sizing:border-box}
   #restic-form{box-sizing:border-box;width:min(1280px,100%);max-height:calc(100vh - 36px);overflow:auto;background:#fff;color:#202a35;border-radius:7px;box-shadow:0 16px 48px #0005;font:14px Arial,sans-serif}
   #restic-form *{box-sizing:border-box} #restic-form .restic-header{padding:16px 22px 12px;border-bottom:1px solid #dfe5ed;display:flex;align-items:center;justify-content:space-between;gap:16px}
   #restic-form h2{margin:0;font-size:20px} #restic-node{margin:5px 0 0;color:#5c6a7a;font-size:13px} #restic-version{color:#64748b;font-size:12px;white-space:nowrap}
   #restic-form .restic-columns{display:grid;grid-template-columns:1.05fr 1fr 1fr;gap:16px;padding:14px 22px 10px}
   #restic-mail-panel{padding:12px 22px;background:#f8fafc;border-bottom:1px solid #e5eaf0} #restic-mail-panel h3{margin:0 0 8px;font-size:15px} #restic-mail-panel .restic-mail-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px 12px}
   #restic-form .restic-card{min-width:0;margin:0;padding:12px 14px;border:1px solid #dfe5ed;border-radius:5px;background:#f8fafc}
   #restic-form .restic-card h3{margin:0 0 10px;font-size:15px;color:#23354a} #restic-form label{display:block;margin:0 0 7px;color:#334155;font-size:12px;font-weight:600}
   #restic-form input,#restic-form select{display:block;width:100%;height:30px;margin:3px 0 0;padding:5px 8px;border:1px solid #b9c4d2;border-radius:3px;background:#fff;color:#202a35;font:13px Arial,sans-serif}
   #restic-form input:focus{outline:2px solid #90bcff;outline-offset:0;border-color:#1769f5} #restic-form input[readonly]{background:#eef2f7;color:#526274}
   #restic-form .restic-row{display:grid;grid-template-columns:1fr 1fr;gap:8px} #restic-form .restic-input-action{display:flex;align-items:end;gap:6px} #restic-form .restic-input-action label{flex:1;min-width:0}
   #restic-form button:not(.restic-primary){background:#fff;color:#285580;border:1px solid #b9c9dc;border-radius:3px;padding:6px 9px;cursor:pointer;font:13px Arial,sans-serif} #restic-form button:not(.restic-primary):hover{background:#edf4ff}
   #restic-form .restic-input-action button{height:30px;margin-bottom:7px;white-space:nowrap} #restic-form .restic-note{color:#64748b;font-size:12px;line-height:1.35;margin:8px 0 0}
   #restic-form .restic-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 22px;border-bottom:1px solid #e5eaf0} #restic-check-result{margin:0;color:#526274;font-size:12px}
   #restic-tasks-panel{padding:8px 22px;background:#f8fafc;border-bottom:1px solid #e5eaf0} #restic-tasks-panel select{max-width:100%;padding:5px;border:1px solid #b9c4d2;border-radius:3px} #restic-tasks-status{margin:6px 0;color:#526274;font-size:12px}
   #restic-form .restic-footer{padding:10px 22px 14px;border-top:1px solid #e5eaf0;display:flex;align-items:center;gap:8px;flex-wrap:wrap} #restic-status{flex:1;min-width:180px;margin:0;color:#40536b;font-size:12px}
   #restic-log-panel{padding:0 22px 10px} #restic-journal{width:100%;height:110px;resize:vertical;padding:8px;border:1px solid #b9c4d2;border-radius:3px;font:12px monospace}
   #restic-backup-log-panel{padding:8px 22px 12px} #restic-backup-log{width:100%;height:260px;resize:vertical;padding:8px;border:1px solid #b9c4d2;border-radius:3px;font:12px monospace;white-space:pre-wrap}
   @media(max-width:900px){#restic-form .restic-columns{grid-template-columns:1fr 1fr}#restic-form .restic-vault{grid-column:1/-1}#restic-mail-panel .restic-mail-grid{grid-template-columns:1fr 1fr}}
   @media(max-width:600px){#restic-overlay{padding:8px}#restic-form{max-height:calc(100vh - 16px)}#restic-form .restic-columns{grid-template-columns:1fr}#restic-form .restic-vault{grid-column:auto}#restic-form .restic-header,#restic-form .restic-columns,#restic-form .restic-controls,#restic-form .restic-footer{padding-left:14px;padding-right:14px}}
  `;document.head.appendChild(style);
  window.ResticPlugin={
   send:function(action,extra){meshserver.send(Object.assign({action:'plugin',plugin:'restic',pluginaction:action},extra||{}));},
   status:function(t){var e=document.getElementById('restic-status');if(e)e.textContent=t;var log=document.getElementById('restic-journal');if(log){log.value+='['+new Date().toLocaleTimeString()+'] '+t+'\n';log.scrollTop=log.scrollHeight;}},
   inject:function(){var target=document.getElementById('p10info');if(target&&!document.getElementById('restic-open')){var b=document.createElement('button');b.id='restic-open';b.textContent='Настроить бекап';b.className='restic-primary';b.style.margin='8px 8px 12px';b.onclick=this.open.bind(this,null);target.insertBefore(b,target.firstChild);}var bar=document.getElementById('devListToolbar')||document.getElementById('devicesButtonBar');if(bar&&!document.getElementById('restic-bulk-open')){var bulk=document.createElement('input');bulk.type='button';bulk.id='restic-bulk-open';bulk.value='Restic';bulk.title='Настроить бекап на выбранных компьютерах';bulk.onclick=this.openBulk.bind(this);var group=document.getElementById('GroupActionButton');if(group&&group.parentNode===bar)bar.insertBefore(bulk,group.nextSibling);else bar.appendChild(bulk);}},
   open:function(selectedNode){
    if(document.getElementById('restic-overlay'))return;
    var n=selectedNode||window.currentNode;if(!n || !n._id){alert('Откройте карточку компьютера.');return;}
    var overlay=document.createElement('div');overlay.id='restic-overlay';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-labelledby','restic-title');
    ['keydown','keypress','keyup'].forEach(function(type){overlay.addEventListener(type,function(event){event.stopPropagation();});});
    overlay.innerHTML=`<form id="restic-form">
      <div class="restic-header"><div><h2 id="restic-title">Настроить резервное копирование</h2><p id="restic-node"></p></div><span id="restic-version"></span></div>
      <div class="restic-controls"><button type="button" id="restic-check">Проверить установку и планировщик</button><button type="button" id="restic-manage">Управление заданиями</button><button type="button" id="restic-log">Журнал</button><button type="button" id="restic-mail-toggle" aria-expanded="false" aria-controls="restic-mail-panel">Настроить почту</button><button type="button" id="restic-install-agent" class="restic-primary">Установить активный агент</button><button type="button" id="restic-agent-cfg-toggle">Сервер агента</button><p id="restic-check-result" role="status">Статус не проверен.</p></div>
      <section id="restic-agent-panel" hidden style="padding:10px 22px;background:#f8fafc;border-bottom:1px solid #e5eaf0"><div class="restic-row"><label>Адрес панели управления<input name="controlUrl" type="url" placeholder="https://restic.example.com"></label><label>Ключ интеграции (ENROLL_API_KEY)<input name="controlEnrollKey" type="password" autocomplete="off" placeholder="Вставьте ключ с сервера"></label></div><p class="restic-note">Настройки сохраняются для вашей учётной записи MeshCentral. Кнопка «Установить активный агент» сама определит User на аптеке и тихо установит службу агента, не затрагивая config.json.</p></section>
      <div id="restic-tasks-panel" hidden><select id="restic-tasks" aria-label="Задание резервного копирования"></select> <button type="button" id="restic-tasks-refresh">Обновить список</button> <button type="button" id="restic-tasks-start">Запустить бекап сейчас</button> <button type="button" id="restic-backup-log-open">Журнал бекапа</button> <button type="button" id="restic-tasks-disable">Отключить</button> <button type="button" id="restic-tasks-delete">Удалить задание</button><p id="restic-tasks-status" role="status">Задания не загружены.</p></div>
      <section id="restic-mail-panel" hidden><h3>Почтовые отчёты</h3><div class="restic-mail-grid">
          <label>Отправлять результаты<select name="mailEnabled"><option value="false">Выключено</option><option value="true">Включено</option></select></label>
          <label>SMTP-сервер<input name="mailServer" placeholder="smtp.example.com"></label><label>Порт<input name="mailPort" type="number" min="1" max="65535" value="587"></label><label>Защита<select name="mailUseSsl"><option value="true">STARTTLS</option><option value="false">Без TLS</option></select></label>
          <label>Логин SMTP<input name="mailUsername" autocomplete="off"></label><label>Пароль SMTP<input name="mailPassword" type="password" autocomplete="new-password"></label><label>От кого<input name="mailFrom" type="email"></label><label>Кому<input name="mailTo" type="email"></label></div><p class="restic-note">Отчёт отправляется после успешного или неуспешного запуска. SMTP-пароль сохраняется на сервере и передаётся на компьютер.</p></section>
      <div class="restic-columns">
        <section class="restic-card"><h3>Параметры бекапа</h3>
          <div class="restic-input-action"><label>Идентификатор точки<input name="user" required></label><button type="button" id="restic-use-name">Имя ПК</button></div>
          <div class="restic-input-action"><label>Пароль шифрования Restic<input name="password" type="password" autocomplete="new-password"></label><button type="button" id="restic-password-load">Загрузить</button></div>
          <div class="restic-input-action"><label>Путь к базе на Windows<input name="source" required value="C:\\База розница\\1Cv8.1CD"></label><button type="button" id="restic-find-source">Найти</button></div><div id="restic-find-panel" hidden><select id="restic-find-results" aria-label="Найденные базы" style="max-width:100%"></select> <button type="button" id="restic-find-use">Выбрать</button><p id="restic-find-status" class="restic-note" role="status"></p></div>
          <div class="restic-row"><label>Лимит загрузки, КБ/с<input name="limit" type="number" min="1" value="350"></label><label>Свободно на диске, ГБ<input name="free" type="number" min="1" value="40"></label></div>
          <div class="restic-row"><label>Хранить циклов<input name="full" type="number" min="1" value="3"></label><label>Инкрементных запусков<input name="incremental" type="number" min="0" value="6"></label></div>
        </section>
        <section class="restic-card"><h3>Хранилище S3</h3>
          <label>Адрес S3<input name="endpoint" type="url" required placeholder="https://"></label>
          <div class="restic-row"><label>Регион<input name="region" required></label><label>Bucket<input name="bucket" required></label></div>
          <label>Префикс<input name="prefix" value="restic"></label><label>Управляющий Access key VK<input name="access" required></label><label>Управляющий Secret key VK<input name="secret" type="password" required autocomplete="new-password"></label>
          <p class="restic-note">Настройки подключения сохраняются автоматически для вашей учётной записи.</p>
        </section>
        <section class="restic-card restic-vault"><h3>Vaultwarden</h3>
          <label>Адрес<input name="vaultServerUrl" type="url" placeholder="https://vault.example.com"></label><label>Учётная запись<input name="vaultAccountEmail" type="email" placeholder="user@example.com"></label><label>Папка<input name="vaultFolderName" value="Restic_Backup"></label>
          <label>API client_id<input name="vaultClientId"></label><label>API client_secret<input name="vaultClientSecret" type="password" autocomplete="off"></label>
          <label>Мастер-пароль<input name="vaultMaster" type="password" autocomplete="off"></label><button type="button" id="restic-vault-unlock">Разблокировать Vaultwarden</button>
          <p class="restic-note">Сессия действует 2 часа. Мастер-пароль не сохраняется.</p>
        </section>
      </div>
      <div id="restic-log-panel" hidden><textarea id="restic-journal" readonly aria-label="Журнал установки"></textarea></div>
      <div id="restic-backup-log-panel" hidden><p>Последние записи выбранного задания. Показан конец каждого файла.</p><textarea id="restic-backup-log" readonly aria-label="Журнал бекапа"></textarea></div>
      <div class="restic-footer"><p id="restic-status" role="status"></p><button type="button" id="restic-close">Закрыть</button><button type="button" id="restic-save">Сохранить настройки</button><button type="submit" class="restic-primary">Создать и установить</button></div>
    </form>`;
    document.body.appendChild(overlay);document.getElementById('restic-node').textContent='Компьютер: '+(n.name||n._id);document.getElementById('restic-version').textContent='Restic '+uiVersion;var self=this;
    var form=document.getElementById('restic-form');form._resticDirty={};form._settingsLoaded=false;form.addEventListener('input',function(e){if(e.target.name&&!['vaultMaster','user','password'].includes(e.target.name)){form._resticDirty[e.target.name]=true;self.queueSave(form);}});
    document.getElementById('restic-log').onclick=function(){var section=document.getElementById('restic-log-panel');section.hidden=!section.hidden;if(!section.hidden)self.readInstallLog(n._id);};
    document.getElementById('restic-mail-toggle').onclick=function(){var panel=document.getElementById('restic-mail-panel');panel.hidden=!panel.hidden;this.setAttribute('aria-expanded',String(!panel.hidden));};
    document.getElementById('restic-agent-cfg-toggle').onclick=function(){var panel=document.getElementById('restic-agent-panel');panel.hidden=!panel.hidden;};
    document.getElementById('restic-install-agent').onclick=function(){self.installActiveAgent(n._id,n.name||'',form);};
    document.getElementById('restic-manage').onclick=function(){var panel=document.getElementById('restic-tasks-panel');panel.hidden=!panel.hidden;if(!panel.hidden)self.manageTasks(n._id,'list');};
    document.getElementById('restic-tasks-refresh').onclick=function(){self.manageTasks(n._id,'list');};
    document.getElementById('restic-tasks-start').onclick=function(){self.taskAction(n._id,'start');};
    document.getElementById('restic-backup-log-open').onclick=function(){var select=document.getElementById('restic-tasks');if(!select||!select.value){self.taskStatus('Выберите задание.');return;}self.readBackupLog(n._id,select.value);};
    document.getElementById('restic-tasks-disable').onclick=function(){self.taskAction(n._id,'disable');};
    document.getElementById('restic-tasks-delete').onclick=function(){self.taskAction(n._id,'delete');};
    document.getElementById('restic-use-name').onclick=function(){var value=self.transliterate(n.name||'');if(!value){self.status('Не удалось получить идентификатор из имени компьютера. Введите его вручную.');return;}if(form.elements.user.value&&form.elements.user.value!==value&&!confirm('Заменить текущий идентификатор точки?'))return;var p=form._passwordPoint;if(p&&p.id!==value){if(form.elements.password.value===p.password)form.elements.password.value='';form._passwordPoint=null;}form.elements.user.value=value;self.lookupVault(form,value);};
    document.getElementById('restic-password-load').onclick=function(){var id=form.elements.user.value.trim();if(!id){self.status('Сначала укажите идентификатор точки.');return;}self.lookupVault(form,id);};
    form.elements.user.addEventListener('input',function(){form._installAfterLookup=false;var p=form._passwordPoint;if(p&&p.id!==form.elements.user.value){if(form.elements.password.value===p.password)form.elements.password.value='';form._passwordPoint=null;}});
    form.elements.user.addEventListener('blur',function(){clearTimeout(form._lookupTimer);form._lookupTimer=setTimeout(function(){var id=form.elements.user.value.trim();if(id&&/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))self.lookupVault(form,id);},300);});
    document.getElementById('restic-find-source').onclick=function(){self.findSource(n._id);};
    document.getElementById('restic-find-use').onclick=function(){var select=document.getElementById('restic-find-results');if(!select.value)return;form.elements.source.value=select.value;form._resticDirty.source=true;self.queueSave(form);self.status('Путь к базе выбран.');};
    document.getElementById('restic-check').onclick=function(){self.check(n._id);};
    document.getElementById('restic-save').onclick=function(){if(!form._settingsLoaded){self.status('Дождитесь загрузки настроек.');return;}self.send('saveSettings',{settings:self.readSettings(form)});self.status('Сохранение настроек…');};
    document.getElementById('restic-vault-unlock').onclick=function(){var master=form.elements.vaultMaster.value;if(!master){self.status('Введите мастер-пароль Vaultwarden.');return;}var serverUrl=form.elements.vaultServerUrl.value.trim(),accountEmail=form.elements.vaultAccountEmail.value.trim(),folderName=form.elements.vaultFolderName.value.trim();if(!serverUrl||!accountEmail||!folderName){self.status('Укажите адрес, учётную запись и папку Vaultwarden.');return;}self.status('Разблокировка Vaultwarden…');self.send('unlockVault',{clientId:form.elements.vaultClientId.value,clientSecret:form.elements.vaultClientSecret.value,master:master,serverUrl:serverUrl,accountEmail:accountEmail,folderName:folderName});form.elements.vaultMaster.value='';};
    self.send('loadSettings');
    document.getElementById('restic-close').onclick=function(){if(self.busy||self._tasksBusy||self._backupLogBusy){alert('Дождитесь завершения операции.');return;}if(!form._settingsLoaded&&Object.keys(form._resticDirty).length){self.status('Не удалось загрузить настройки: сохранение изменений невозможно.');return;}self.flushSave(form);overlay.remove();};
    form.onsubmit=function(e){e.preventDefault();if(self.busy)return;var f=e.target;var node=n._id;if(!f._settingsLoaded){self.status('Дождитесь загрузки настроек перед установкой.');return;}if(!f.elements.password.value){f._installAfterLookup=true;self.lookupVault(f,f.elements.user.value);return;}if(!confirm('Сохранить пароль в Vaultwarden и установить бекап на выбранном компьютере?'))return;self.flushSave(f);self.busy=true;self.node=node;self.parts=[];self.status('Сохранение пароля точки в Vaultwarden…');self.timer=setTimeout(function(){self.fail('Сервер не ответил вовремя. Проверьте папку Vaultwarden перед повтором.');},120000);var config=self.readSettings(f);delete config.VaultClientId;delete config.VaultClientSecret;delete config.VaultServerUrl;delete config.VaultAccountEmail;delete config.VaultFolderName;config.User=f.elements.user.value;config.Password=f.elements.password.value;config.StorageType='S3';self.pendingConfig=config;self.send('saveVault',{id:config.User,password:config.Password});};
   },
   settingNames:{S3Endpoint:'endpoint',S3Region:'region',S3Bucket:'bucket',S3Prefix:'prefix',S3AccessKeyId:'access',S3SecretAccessKey:'secret',SourcePath:'source',UploadLimitKbps:'limit',MinFreeHddGb:'free',RetentionFullCount:'full',RetentionIncrementalCount:'incremental',VaultClientId:'vaultClientId',VaultClientSecret:'vaultClientSecret',VaultServerUrl:'vaultServerUrl',VaultAccountEmail:'vaultAccountEmail',VaultFolderName:'vaultFolderName',MailEnabled:'mailEnabled',MailServer:'mailServer',MailPort:'mailPort',MailUseSsl:'mailUseSsl',MailUsername:'mailUsername',MailPassword:'mailPassword',MailFrom:'mailFrom',MailTo:'mailTo',ControlUrl:'controlUrl',ControlEnrollKey:'controlEnrollKey'},
   queueSave:function(form){var self=this;clearTimeout(form._saveTimer);form._saveTimer=setTimeout(function(){self.flushSave(form);},1000);},
   flushSave:function(form){if(!form._saveTimer)return;clearTimeout(form._saveTimer);form._saveTimer=null;if(!form._settingsLoaded){form._saveWaiting=true;return;}this.send('saveSettings',{settings:this.readSettings(form),automatic:true});},
   lookupVault:function(form,id){clearTimeout(form._lookupTimer);if(this._vaultLookup&&this._vaultLookup.form===form&&this._vaultLookup.id===id)return;var requestId=Array.from(crypto.getRandomValues(new Uint8Array(12)),function(x){return x.toString(16).padStart(2,'0');}).join('');this._vaultLookup={form:form,id:id,requestId:requestId,oldPassword:form.elements.password.value};this.status('Поиск пароля точки в Vaultwarden…');this.send('findVault',{id:id,requestId:requestId});},
   vaultResult:function(m){if(m.lookup&&this.bulk){this.bulkLookupResult(m);return;}if(m.lookup){var q=this._vaultLookup;if(!q||q.requestId!==m.requestId||q.id!==m.id)return;this._vaultLookup=null;var f=document.getElementById('restic-form');if(f!==q.form||f.elements.user.value!==q.id){if(q.form)q.form._installAfterLookup=false;return;}if(m.error){f._installAfterLookup=false;this.status('Vaultwarden: '+m.error);return;}if(f.elements.password.value!==q.oldPassword){f._installAfterLookup=false;this.status('Поле пароля изменилось во время поиска. При необходимости нажмите «Загрузить».');return;}if(m.found!==true&&m.found!==false){f._installAfterLookup=false;this.status('Vaultwarden: invalid lookup response');return;}if(m.found===true&&(typeof m.password!=='string'||!m.password)){f._installAfterLookup=false;this.status('Vaultwarden: invalid password');return;}if(m.found===false){if(q.oldPassword){this.status('В Vaultwarden запись не найдена. Введённый пароль сохранён в форме.');return;}var bytes=new Uint8Array(32);crypto.getRandomValues(bytes);var raw='';for(var i=0;i<bytes.length;i++)raw+=String.fromCharCode(bytes[i]);var password=btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');f.elements.password.value=password;f._passwordPoint={id:q.id,password:password};if(f._installAfterLookup){f._installAfterLookup=false;f.requestSubmit();return;}this.status('Для новой точки создан пароль. При установке он будет сохранён в Vaultwarden.');return;}if(q.oldPassword&&q.oldPassword!==m.password&&!confirm('Заменить введённый пароль на сохранённый в Vaultwarden?'))return;f.elements.password.value=m.password;f._passwordPoint={id:q.id,password:m.password};if(f._installAfterLookup){f._installAfterLookup=false;f.requestSubmit();return;}this.status('Найден существующий пароль точки в Vaultwarden.');return;}if(m.error){if(this.busy)this.fail(m.error);else this.status('Vaultwarden: '+m.error);return;}if(m.unlocked){this.status('Vaultwarden разблокирован на 2 часа.');var f=document.getElementById('restic-form');if(f&&f.elements.user.value)this.lookupVault(f,f.elements.user.value);return;}if(m.saved&&this.busy&&this.pendingConfig){this.status('Пароль сохранён. Создание пакета…');var config=this.pendingConfig;this.pendingConfig=null;this.send('build',{config:config});}},
   transliterate:function(name){var map={'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'};var out='';for(var ch of name.toLowerCase()){if(Object.prototype.hasOwnProperty.call(map,ch))out+=map[ch];else if(/[a-z0-9._-]/.test(ch))out+=ch;else out+='-';}out=out.replace(/-+/g,'-').replace(/^[^a-z0-9]+|[.\-_]+$/g,'');if(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(out))out='point-'+out;return out.slice(0,80).replace(/[.\-_]+$/g,'');},
   readSettings:function(form){var result={};for(var key in this.settingNames)result[key]=form.elements[this.settingNames[key]].value;return result;},
   settings:function(m){var form=document.getElementById('restic-form');if(!form)return;if(m.error){this.status('Ошибка настроек: '+m.error);return;}if(m.saved){if(!m.automatic)this.status('Настройки сохранены.');return;}if(m.settings){for(var key in this.settingNames){var field=this.settingNames[key];if(!form._resticDirty[field]&&typeof m.settings[key]==='string')form.elements[field].value=m.settings[key];}form._settingsLoaded=true;if(form._saveWaiting){form._saveWaiting=false;this.queueSave(form);}}},
   openBulk:function(){
    if(document.getElementById('restic-overlay'))return;
    if(typeof getCheckedDevices!=='function'||typeof getNodeFromId!=='function'){alert('Выбор компьютеров недоступен.');return;}
    var self=this,ids=getCheckedDevices();if(!ids.length||ids.length>100){alert('Выберите от 1 до 100 компьютеров.');return;}
    var entries=ids.map(function(id){var n=getNodeFromId(id);return n?{node:n,id:self.transliterate(n.name||''),scanned:false}:null;});
    if(entries.some(function(e){return !e;})){alert('Не удалось получить данные всех компьютеров.');return;}
    self.open(entries[0].node);var form=document.getElementById('restic-form');if(!form)return;
    document.getElementById('restic-title').textContent='Массовая настройка резервного копирования';
    document.getElementById('restic-node').textContent='Выбрано компьютеров: '+entries.length;
    ['user','password','source'].forEach(function(k){var el=form.elements[k];el.required=false;el.closest('.restic-input-action').style.display='none';});
    document.querySelector('#restic-form .restic-controls').style.display='none';
    document.getElementById('restic-find-panel').style.display='none';
    var panel=document.createElement('section');panel.style.cssText='padding:12px 22px;max-height:40vh;overflow:auto;border-bottom:1px solid #dfe5ed';
    var intro=document.createElement('p');intro.textContent='Проверьте идентификаторы и результаты поиска. Если путь отличается от стандартного, выберите его вручную.';panel.appendChild(intro);
    var scan=document.createElement('button');scan.type='button';scan.textContent='Найти базы на выбранных';panel.appendChild(scan);
    var bulkAgentBtn=document.createElement('button');bulkAgentBtn.type='button';bulkAgentBtn.textContent='Установить активный агент на выбранных';bulkAgentBtn.style.marginLeft='8px';panel.appendChild(bulkAgentBtn);
    var bulkAgentCfgBtn=document.createElement('button');bulkAgentCfgBtn.type='button';bulkAgentCfgBtn.textContent='Сервер агента';bulkAgentCfgBtn.style.marginLeft='8px';panel.appendChild(bulkAgentCfgBtn);
    bulkAgentCfgBtn.onclick=function(){var ap=document.getElementById('restic-agent-panel');if(ap)ap.hidden=!ap.hidden;};
    entries.forEach(function(item){var row=document.createElement('div');row.style.cssText='display:grid;grid-template-columns:auto 1.1fr 1fr 1.3fr;gap:8px;align-items:center;border-top:1px solid #dfe5ed;padding:8px 0';var name=document.createElement('span');name.textContent=item.node.name||item.node._id;var include=document.createElement('input');include.type='checkbox';include.checked=true;include.style.width='auto';include.setAttribute('aria-label','Включить компьютер: '+name.textContent);var point=document.createElement('input');point.value=item.id;point.setAttribute('aria-label','Идентификатор точки: '+name.textContent);var path=document.createElement('select');path.setAttribute('aria-label','Путь к базе: '+name.textContent);var note=document.createElement('span');note.style.cssText='grid-column:1/-1;color:#526274';note.textContent='Ожидает поиска';row.appendChild(include);row.appendChild(name);row.appendChild(point);row.appendChild(path);row.appendChild(note);panel.appendChild(row);item.include=include;item.point=point;item.path=path;item.note=note;});
    form.insertBefore(panel,form.querySelector('.restic-footer'));var scanning=false;
    document.getElementById('restic-close').onclick=function(){if(self.busy||self.bulk||scanning){self.status('Дождитесь завершения операции.');return;}self.flushSave(form);document.getElementById('restic-overlay').remove();};
    scan.onclick=function(){if(scanning||self.busy||self.bulk)return;scanning=true;scan.disabled=true;var i=0;function next(){if(i>=entries.length){scanning=false;scan.disabled=false;self.status('Поиск завершён. Проверьте пути перед установкой.');return;}var e=entries[i++];e.scanned=false;e.path.replaceChildren();if(!(e.node.conn&1)){e.note.textContent='Агент не подключён';next();return;}e.note.textContent='Поиск базы…';self.findSource(e.node._id,function(result,message){if(!result||result.error){e.note.textContent=message+' Проверьте компьютер и повторите поиск.';next();return;}var paths=result.paths.filter(function(p){return typeof p==='string'&&/^C:\\/i.test(p)&&/\\1Cv8\.1CD$/i.test(p);});if(!paths.length){e.note.textContent='База не найдена.';next();return;}var choose=document.createElement('option');choose.value='';choose.textContent='Выберите путь';e.path.appendChild(choose);paths.forEach(function(p){var o=document.createElement('option');o.value=p;o.textContent=p;e.path.appendChild(o);});e.scanned=true;var def='C:\\База Розница\\1Cv8.1CD';if(!result.skipped&&!result.incomplete&&paths.length===1&&paths[0].toLowerCase()===def.toLowerCase())e.path.value=paths[0];e.note.textContent=e.path.value?'Стандартный путь найден.':'Выберите найденную базу.';if(result.skipped||result.incomplete)e.note.textContent += " " + message;next();});}next();};
    bulkAgentBtn.onclick=function(){
     if(scanning||self.busy||self.bulk)return;
     var controlUrl=form.elements.controlUrl&&form.elements.controlUrl.value.trim();
     if(!controlUrl){var ap=document.getElementById('restic-agent-panel');if(ap)ap.hidden=false;self.status('Укажите адрес панели управления в разделе «Сервер агента».');return;}
     var enrollKey=form.elements.controlEnrollKey&&form.elements.controlEnrollKey.value.trim();
     if(!enrollKey){var ap=document.getElementById('restic-agent-panel');if(ap)ap.hidden=false;self.status('Укажите ключ интеграции (ENROLL_API_KEY) в разделе «Сервер агента».');return;}
     var chosen=entries.filter(function(e){return e.include.checked;});
     if(!chosen.length){self.status('Выберите хотя бы один компьютер.');return;}
     if(!confirm('Установить активный агент на '+chosen.length+' выбранных компьютерах? Существующие конфиги бэкапа не изменятся.'))return;
     self.flushSave(form);
     self.bulk={entries:chosen,allEntries:entries,index:0,mode:'agent',controlUrl:controlUrl,enrollKey:enrollKey,scan:scan,bulkAgentBtn:bulkAgentBtn};
     scan.disabled=true;bulkAgentBtn.disabled=true;
     entries.forEach(function(e){e.include.disabled=true;e.point.disabled=true;e.path.disabled=true;});
     self.bulkNext();
    };
    form.onsubmit=function(ev){ev.preventDefault();if(scanning||self.busy||self.bulk)return;if(self.bulkBlocked){self.status('Результат предыдущей операции неизвестен. Проверьте точку и обновите страницу.');return;}if(!form._settingsLoaded){self.status('Дождитесь загрузки настроек.');return;}var chosen=entries.filter(function(e){return e.include.checked;});if(!chosen.length){self.status('Выберите хотя бы один компьютер.');return;}var seen=new Set();for(var i=0;i<chosen.length;i++){var e=chosen[i],id=e.point.value.trim();if(!/^[a-z0-9][a-z0-9._-]{0,66}$/.test(id)||/\.$/.test(id)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(id)||seen.has(id)){self.status('Проверьте идентификаторы: они должны быть корректными и уникальными.');return;}seen.add(id);if(!e.scanned||!e.path.value){self.status('Для каждого выбранного компьютера найдите и выберите базу.');return;}}
     if(!form.reportValidity())return;if(!confirm('Установить бекап на '+chosen.length+' выбранных компьютерах?'))return;self.flushSave(form);var config=self.readSettings(form);delete config.VaultClientId;delete config.VaultClientSecret;delete config.VaultServerUrl;delete config.VaultAccountEmail;delete config.VaultFolderName;self.bulk={entries:chosen,allEntries:entries,index:0,config:config,scan:scan,bulkAgentBtn:bulkAgentBtn};scan.disabled=true;bulkAgentBtn.disabled=true;entries.forEach(function(e){e.include.disabled=true;e.point.disabled=true;e.path.disabled=true;});self.bulkNext();};
   },
   bulkNext:function(){var b=this.bulk;if(!b)return;if(b.index>=b.entries.length||b.stop){this.bulk=null;this.busy=false;b.scan.disabled=false;if(b.bulkAgentBtn)b.bulkAgentBtn.disabled=false;b.allEntries.forEach(function(e){e.include.disabled=false;e.point.disabled=false;e.path.disabled=false;});this.status(b.stop?'Обработка остановлена: результат неизвестен. Проверьте точку и обновите страницу.':'Массовая операция завершена. Проверьте результат каждой точки.');return;}var self=this,item=b.entries[b.index];if(!((getNodeFromId(item.node._id)||{}).conn&1)){this.bulkDone('Агент MeshCentral отключён; пропущено.');return;}self.busy=true;self.node=item.node._id;if(b.mode==='agent'){item.note.textContent='Поиск User в C:\\restic…';self.discoverInstalledUser(item.node._id,function(user,errMsg){if(errMsg){self.bulkDone(errMsg);return;}item.note.textContent='Найден User: '+user+'. Установка агента…';self._agentInstallMode=true;self.parts=[];self.timer=setTimeout(function(){self.fail('Таймаут загрузки установщика агента.');},60000);self.send('fetchAgentInstaller',{id:user,controlUrl:b.controlUrl,enrollKey:b.enrollKey});});return;}item.note.textContent='Поиск пароля в Vaultwarden…';var id=item.point.value.trim(),requestId=Array.from(crypto.getRandomValues(new Uint8Array(12)),function(x){return x.toString(16).padStart(2,'0');}).join('');self._bulkLookup={id:id,requestId:requestId};self.timer=setTimeout(function(){self._bulkLookup=null;self.bulk.stop=true;self.bulkBlocked=true;self.fail('Vaultwarden не ответил; проверьте запись перед повтором.');},120000);self.send('findVault',{id:id,requestId:requestId});},
   bulkLookupResult:function(m){var q=this._bulkLookup,b=this.bulk;if(!q||!b||m.id!==q.id||m.requestId!==q.requestId)return;clearTimeout(this.timer);this._bulkLookup=null;if(m.error){this.fail('Vaultwarden: '+m.error);return;}if(m.found!==true&&m.found!==false){this.fail('Некорректный ответ Vaultwarden.');return;}var password=m.password;if(m.found===true&&(typeof password!=='string'||!password)){this.fail('Пустой пароль в Vaultwarden.');return;}if(m.found===false){var bytes=new Uint8Array(32);crypto.getRandomValues(bytes);var raw='';for(var i=0;i<bytes.length;i++)raw+=String.fromCharCode(bytes[i]);password=btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}var item=b.entries[b.index];var config=Object.assign({},b.config,{User:q.id,Password:password,SourcePath:item.path.value,StorageType:'S3'});this.pendingConfig=config;this.parts=[];item.note.textContent='Сохранение пароля в Vaultwarden…';var self=this;this.timer=setTimeout(function(){if(self.bulk){self.bulk.stop=true;self.bulkBlocked=true;}self.fail('Сохранение пароля не подтверждено. Проверьте Vaultwarden перед повтором.');},120000);this.send('saveVault',{id:q.id,password:password});},
   bulkDone:function(message){var b=this.bulk;if(!b)return;clearTimeout(this.timer);this._bulkLookup=null;this.pendingConfig=null;b.entries[b.index].note.textContent=message;b.index++;this.busy=false;var self=this;setTimeout(function(){self.bulkNext();},0);},
   taskAction:function(node,action){var select=document.getElementById('restic-tasks');if(!select||!select.value){this.taskStatus('Выберите задание.');return;}var point=select.value;if(action==='start'){this.manageTasks(node,action,point);return;}var verb=action==='delete'?'удалить':'отключить',device=document.getElementById('restic-node');if(!confirm((device?device.textContent:'Компьютер: '+node)+'\nЗадание: ResticBackup_'+point+'\n\nВы уверены, что хотите '+verb+' это задание? Файлы и резервные копии сохранятся.'))return;this.manageTasks(node,action,point);},
   taskStatus:function(message){var e=document.getElementById('restic-tasks-status');if(e)e.textContent=message;},
   manageTasks:function(node,action,point){
    var self=this;if(self._tasksBusy||self._backupLogBusy||self._findBusy){self.taskStatus('Дождитесь завершения предыдущей операции.');return;}if(['list','start','disable','delete'].indexOf(action)<0||(action!=='list'&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(point||'')))return;
    self._tasksBusy=true;self.taskStatus(action==='list'?'Получение списка заданий…':'Выполнение операции…');var dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),prefix='restic-tasks-'+id,marker=(dir+'/'+prefix).replace(/\//g,'\\');
    var guard=String.raw`function Eligible($t){if($null -eq $t -or $t.TaskPath -ne '\' -or $t.TaskName -notmatch '^ResticBackup_([A-Za-z0-9][A-Za-z0-9._-]{0,99})$'){return $false};$u=$Matches[1];foreach($d in @((Join-Path 'C:\restic' $u),'C:\restic')){$c=Join-Path $d 'config.json';$b=Join-Path $d 'backup.ps1';$r=Join-Path $d 'restic.exe';if((Test-Path -LiteralPath $c) -and (Test-Path -LiteralPath $b) -and (Test-Path -LiteralPath $r)){$v=Get-Content -LiteralPath $c -Raw -Encoding UTF8 | ConvertFrom-Json;if($v.User -ceq $u -and @($t.Actions | Where-Object { $_.Execute -match '(?i)(^|\\)(powershell|pwsh)(\.exe)?$' -and $_.Arguments -match ('(?i)(?:^|\s)-file\s+"?'+[regex]::Escape($b)+'"?(?=\s|$)') }).Count -gt 0){return $true}}};return $false};`;
    var body;if(action==='list'){body="$tasks=@(Get-ScheduledTask -TaskPath '\\' -TaskName 'ResticBackup_*' -ErrorAction SilentlyContinue);foreach($t in $tasks){if(Eligible $t){$u=$t.TaskName.Substring(13);$encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($u)).TrimEnd('=').Replace('+','-').Replace('/','_');$state=[string]$t.State;if($state -notmatch '^(Ready|Running|Disabled|Queued|Unknown)$'){$state='Unknown'};New-Item -ItemType File -Force -Path ($m+'.item-'+$encoded+'-'+$state) | Out-Null}};New-Item -ItemType File -Force -Path ($m+'.done') | Out-Null";}else if(action==='start'){body="$t=Get-ScheduledTask -TaskPath '\\' -TaskName 'ResticBackup_"+point+"' -ErrorAction SilentlyContinue;if((-not (Eligible $t)) -or (@($t.Actions).Count -ne 1)){New-Item -ItemType File -Force -Path ($m+'.missing') | Out-Null}elseif($t.State -in @('Running','Queued')){New-Item -ItemType File -Force -Path ($m+'.running') | Out-Null}elseif($t.State -eq 'Disabled'){New-Item -ItemType File -Force -Path ($m+'.disabled') | Out-Null}elseif($t.State -ne 'Ready'){New-Item -ItemType File -Force -Path ($m+'.notready') | Out-Null}else{Start-ScheduledTask -InputObject $t -ErrorAction Stop;New-Item -ItemType File -Force -Path ($m+'.started') | Out-Null}";}else{body="$t=Get-ScheduledTask -TaskPath '\\' -TaskName 'ResticBackup_"+point+"' -ErrorAction SilentlyContinue;if(-not (Eligible $t)){New-Item -ItemType File -Force -Path ($m+'.missing') | Out-Null}elseif($t.State -in @('Running','Queued')){New-Item -ItemType File -Force -Path ($m+'.running') | Out-Null}else{"+(action==='disable'?"Disable-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null":"if($t.State -ne 'Disabled'){Disable-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null};$t=Get-ScheduledTask -TaskPath '\\' -TaskName $t.TaskName -ErrorAction Stop;if(($t.State -in @('Running','Queued')) -or (-not (Eligible $t))){throw 'Task changed or is running'};Unregister-ScheduledTask -InputObject $t -Confirm:$false -ErrorAction Stop")+";New-Item -ItemType File -Force -Path ($m+'.changed') | Out-Null}";}
    var script="$ErrorActionPreference='Stop';$m='"+marker+"';"+guard+"try{"+body+"}catch{New-Item -ItemType File -Force -Path ($m+'.error') | Out-Null}";
    var encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join('')),redirect,ended=false,timer,interval,start=Date.now();
    var responseId='restic-task-'+id,previousMessage=meshserver.onMessage;
    function interceptTaskMessage(){var args=Array.prototype.slice.call(arguments),m=args.find(function(x){return x&&typeof x==='object'&&x.action==='runcommands'&&x.responseid===responseId;});if(m&&m.result&&m.result!=='OK')finish(m.result==='Access denied'?'Нет права запускать команды на компьютере.':'Сервер отклонил команду: '+m.result);if(typeof previousMessage==='function')return previousMessage.apply(this,args);}
    meshserver.onMessage=interceptTaskMessage;
    function finish(message){if(ended)return;ended=true;clearTimeout(timer);clearInterval(interval);if(meshserver.onMessage===interceptTaskMessage)meshserver.onMessage=previousMessage;try{redirect.Stop();}catch(e){}self._tasksBusy=false;self.taskStatus(message);}
    function query(){if(Date.now()-start>60000){finish('Результат неизвестен: время ожидания истекло. Обновите список перед повтором.');return;}try{redirect.sendText(JSON.stringify({action:'ls',reqid:91,path:dir}));}catch(e){finish('Результат неизвестен: файловое соединение прервано.');}}
    var protocol=CreateRemoteFiles(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||Number(m.reqid)!==91||!Array.isArray(m.dir))return;var hits=m.dir.filter(function(x){return x.n.indexOf(prefix+'.')===0;});var terminal=hits.find(function(x){return /\.(done|changed|missing|running|started|disabled|notready|error)$/.test(x.n);});if(!terminal)return;try{redirect.sendText(JSON.stringify({action:'rm',reqid:92,path:dir,delfiles:hits.map(function(x){return x.n;}),rec:false}));}catch(e){}var code=terminal.n.slice(prefix.length+1);if(code==='done'){var select=document.getElementById('restic-tasks');if(!select){finish('Окно закрыто.');return;}select.replaceChildren();hits.forEach(function(x){var match=x.n.match(/\.item-([A-Za-z0-9_-]+)-(Ready|Running|Disabled|Queued|Unknown)$/);if(!match)return;try{var value=atob(match[1].replace(/-/g,'+').replace(/_/g,'/'));if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value))return;var opt=document.createElement('option');opt.value=value;opt.textContent='ResticBackup_'+value+' — '+match[2];select.appendChild(opt);}catch(e){}});finish(select.options.length?'Выберите задание.':'Подходящие задания Restic не найдены.');}else if(code==='changed'){finish(action==='delete'?'Задание удалено. Файлы и резервные копии сохранены.':'Задание отключено.');self.manageTasks(node,'list');}else if(code==='started')finish('Планировщик принял запрос на запуск. Результат проверьте позже по почтовому отчёту или журналу бекапа на компьютере.');else if(code==='disabled')finish('Задание отключено; запуск не выполнен.');else if(code==='notready')finish('Состояние задания неизвестно; запуск не выполнен.');else if(code==='running')finish('Задание выполняется. Дождитесь завершения и повторите.');else if(code==='missing')finish('Задание не найдено или его конфигурация изменилась. Обновите список.');else finish('Ошибка планировщика или недостаточно прав.');});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);try{meshserver.send({action:'runcommands',nodeids:[node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded,responseid:responseId});query();interval=setInterval(query,3000);}catch(e){finish('Не удалось отправить команду.');}}else if(state===0&&!ended)finish('Результат неизвестен: файловое соединение прервано.');};timer=setTimeout(function(){finish('Не удалось подключить файловый канал.');},30000);try{redirect.Start(node);}catch(e){finish('Не удалось подключиться к компьютеру.');}
   },
   fileProtocol:function(onText,onBinary){return CreateRemoteFiles(onText,function(data){var bytes;if(typeof data==='string'){if(data.charAt(0)==='{'){try{var msg=JSON.parse(data);if(msg&&typeof msg==='object'){onText(data);return;}}catch(e){}}}else if(data instanceof ArrayBuffer)bytes=new Uint8Array(data);else if(ArrayBuffer.isView(data))bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);if(bytes&&bytes[0]===123){try{var text=new TextDecoder('utf-8').decode(bytes),msg=JSON.parse(text);if(msg&&typeof msg==='object'){onText(text);return;}}catch(e){}}onBinary(data);});},
   findSource:function(node,callback){
    var self=this,button=document.getElementById('restic-find-source'),panel=document.getElementById('restic-find-panel'),status=document.getElementById('restic-find-status'),select=document.getElementById('restic-find-results');if(!button||!panel||!status||!select||self._findBusy||self._backupLogBusy||self._tasksBusy)return;self._findBusy=true;button.disabled=true;panel.hidden=false;select.replaceChildren();status.textContent='Поиск на диске C: может занять несколько минут…';
    var dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),name='restic-find-'+id+'.json',out=(dir+'/'+name).replace(/\//g,'\\');
    var script=String.raw`$ErrorActionPreference='Stop';$result=@{paths=@();skipped=0;incomplete=$false;error=$null};try{$preferred='C:\База Розница\1Cv8.1CD';if([IO.File]::Exists($preferred)){$result.paths+= $preferred}else{foreach($d in [IO.Directory]::EnumerateDirectories('C:\')){if($result.paths.Count -ge 100){$result.incomplete=$true;break};try{if(([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint) -ne 0){$result.skipped++;continue};$f=[IO.Path]::Combine($d,'1Cv8.1CD');if([IO.File]::Exists($f)){$result.paths+= $f}}catch{$result.skipped++}}}}catch{$result.error='search failed'};$json=ConvertTo-Json -InputObject $result -Compress -Depth 3;[IO.File]::WriteAllText('`+out+String.raw`.tmp',$json,(New-Object Text.UTF8Encoding($false)));[IO.File]::Move('`+out+String.raw`.tmp','`+out+String.raw`')`;
    var utf16='';for(var si=0;si<script.length;si++){var code=script.charCodeAt(si);utf16+=String.fromCharCode(code&255,code>>8);}var encoded=btoa(utf16),redirect,ended=false,timer,interval,start=Date.now(),downloading=false,parts=[],size=0,downloadId=123;
    var responseId='restic-scan-'+id,previousMessage=meshserver.onMessage;
    function interceptMessage(){var args=Array.prototype.slice.call(arguments),m=args.find(function(x){return x&&typeof x==='object'&&x.action==='runcommands'&&x.responseid===responseId;});if(m&&m.result&&m.result!=='OK')finish(m.result==='Access denied'?'Нет права запускать команды на компьютере.':'Сервер отклонил запуск поиска: '+m.result);if(typeof previousMessage==='function')return previousMessage.apply(this,args);}
    meshserver.onMessage=interceptMessage;
    function finish(message,result){if(ended)return;ended=true;clearTimeout(timer);clearInterval(interval);if(meshserver.onMessage===interceptMessage)meshserver.onMessage=previousMessage;try{redirect.Stop();}catch(e){}self._findBusy=false;if(button.isConnected)button.disabled=false;if(status.isConnected)status.textContent=message;if(callback)callback(result||null,message);}
    function send(m){redirect.sendText(JSON.stringify(m));}function query(){if(Date.now()-start>230000){finish('Время ожидания истекло. Поиск на компьютере может ещё завершаться.');return;}try{send({action:'ls',reqid:71,path:dir});}catch(e){finish('Файловое соединение прервано.');}}
    var protocol=window.ResticPlugin.fileProtocol(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m)return;if(Number(m.reqid)===71&&Array.isArray(m.dir)&&!downloading&&m.dir.some(function(x){return x.n===name;})){downloading=true;send({action:'download',sub:'start',id:downloadId,path:dir+'/'+name});}else if(m.action==='download'&&String(m.id)===String(downloadId)){if(m.sub==='start')send({action:'download',sub:'startack',id:downloadId});else if(m.sub==='cancel')finish('Не удалось прочитать результат поиска.');}},function(data){if(ended||!downloading)return;var bytes;if(typeof data==='string'){bytes=new Uint8Array(data.length);for(var i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i)&255;}else if(data instanceof ArrayBuffer)bytes=new Uint8Array(data);else if(ArrayBuffer.isView(data))bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);else return;if(bytes.length<4){finish('Некорректный результат поиска.');return;}size+=bytes.length-4;if(size>262144){finish('Результат поиска слишком велик.');return;}parts.push(bytes.slice(4));if(!(bytes[3]&1)){send({action:'download',sub:'ack',id:downloadId});return;}try{var content=new Uint8Array(size),offset=0;parts.forEach(function(p){content.set(p,offset);offset+=p.length;});var result=JSON.parse(new TextDecoder('utf-8').decode(content));if(!Array.isArray(result.paths))throw Error('invalid');result.paths.forEach(function(path){if(typeof path!=='string'||!/^C:\\/i.test(path)||!/\\1Cv8\.1CD$/i.test(path))return;var opt=document.createElement('option');opt.value=path;opt.textContent=path;select.appendChild(opt);});send({action:'rm',reqid:72,path:dir,delfiles:[name],rec:false});var note=result.incomplete?' Поиск завершён не полностью.':'';if(result.skipped)note+=' Пропущено недоступных папок: '+result.skipped+'.';finish(result.error?'Ошибка поиска на компьютере.':select.options.length?'Найдено баз: '+select.options.length+'. Выберите нужную.'+note:'Файл не найден.'+note,result);}catch(e){finish('Не удалось обработать результат поиска.');}});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);try{meshserver.send({action:'runcommands',nodeids:[node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded,responseid:responseId});query();interval=setInterval(query,3000);}catch(e){finish('Не удалось запустить поиск.');}}else if(state===0&&!ended)finish('Файловое соединение прервано.');};timer=setTimeout(function(){finish('Не удалось подключить файловый канал.');},30000);try{redirect.Start(node);}catch(e){finish('Не удалось подключиться к компьютеру.');}
   },
   backupLogScript:function(point,out){
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(point||'')||!/^[A-Za-z]:\\.*\\restic-backup-log-[a-f0-9]{32}\.json$/.test(out||''))throw Error('Invalid backup log request');
    return String.raw`$ErrorActionPreference='Stop';$u='`+point+String.raw`';$out='`+out+String.raw`';$result=@{point=$u;status='error';message='error';files=@()};try{
 $t=Get-ScheduledTask -TaskPath '\' -TaskName ('ResticBackup_'+$u) -ErrorAction Stop;$dirs=@();
 foreach($d in @((Join-Path 'C:\restic' $u),'C:\restic')){
  $c=Join-Path $d 'config.json';$b=Join-Path $d 'backup.ps1';$r=Join-Path $d 'restic.exe';
  if((Test-Path -LiteralPath $c -PathType Leaf) -and (Test-Path -LiteralPath $b -PathType Leaf) -and (Test-Path -LiteralPath $r -PathType Leaf)){
   $v=Get-Content -LiteralPath $c -Raw -Encoding UTF8 | ConvertFrom-Json;
   if($v.User -ceq $u -and @($t.Actions | Where-Object { $_.Execute -match '(?i)(^|\\)(powershell|pwsh)(\.exe)?$' -and $_.Arguments -match ('(?i)(?:^|\s)-file\s+"?'+[regex]::Escape($b)+'"?(?=\s|$)') }).Count -gt 0){$dirs+= $d}
  }
 }
 if($dirs.Count -eq 0){$result.message='not_found'}elseif($dirs.Count -ne 1){$result.message='ambiguous'}else{
  foreach($name in @('backup_info.log','backup_error.log')){
   $p=Join-Path $dirs[0] $name;$item=@{name=$name;state='missing';text='';truncated=$false};
   if(Test-Path -LiteralPath $p -PathType Leaf){try{
    $f=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete));
    try{$length=$f.Length;$offset=[Math]::Max([long]0,$length-131072);[void]$f.Seek($offset,[IO.SeekOrigin]::Begin);$buffer=New-Object byte[] ([int]($length-$offset));$total=0;while($total -lt $buffer.Length){$n=$f.Read($buffer,$total,$buffer.Length-$total);if($n -eq 0){break};$total+=$n};$text=[Text.Encoding]::UTF8.GetString($buffer,0,$total);if($offset -gt 0){$i=$text.IndexOf([char]10);if($i -ge 0){$text=$text.Substring($i+1)}};$item.text=$text;$item.truncated=($offset -gt 0);$item.state='ok'}finally{$f.Dispose()}
   }catch{$item.state='unavailable'}}
   $result.files+= $item
  }
  $result.status='ok';$result.message=''
 }
}catch{$result.message='error'}
$json=ConvertTo-Json -InputObject $result -Depth 5 -Compress;[IO.File]::WriteAllText(($out+'.tmp'),$json,(New-Object Text.UTF8Encoding($false)));[IO.File]::Move(($out+'.tmp'),$out)`;
   },
   readBackupLog:function(node,point){
    var self=this,area=document.getElementById('restic-backup-log'),panel=document.getElementById('restic-backup-log-panel');
    if(!area||!panel||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(point||'')){self.taskStatus('Выберите задание.');return;}
    if(self._backupLogBusy||self._tasksBusy||self._findBusy){self.taskStatus('Дождитесь завершения предыдущей операции.');return;}
    self._backupLogBusy=true;panel.hidden=false;area.value='Загрузка журнала бекапа…';self.taskStatus('Загрузка журнала бекапа…');
    var dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),name='restic-backup-log-'+id+'.json',out=(dir+'/'+name).replace(/\//g,'\\');
    var script=self.backupLogScript(point,out),encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join('')),redirect,ended=false,timer,interval,start=Date.now(),downloading=false,parts=[],size=0,downloadId=231,responseId='restic-backup-log-'+id,previousMessage=meshserver.onMessage;
    function intercept(){var args=Array.prototype.slice.call(arguments),m=args.find(function(x){return x&&typeof x==='object'&&x.action==='runcommands'&&x.responseid===responseId;});if(m&&m.result&&m.result!=='OK')finish(m.result==='Access denied'?'Нет права запускать команды на компьютере.':'Сервер отклонил запрос: '+m.result);if(typeof previousMessage==='function')return previousMessage.apply(this,args);}
    meshserver.onMessage=intercept;
    function finish(message){if(ended)return;ended=true;clearTimeout(timer);clearInterval(interval);if(meshserver.onMessage===intercept)meshserver.onMessage=previousMessage;try{if(redirect)redirect.sendText(JSON.stringify({action:'rm',reqid:233,path:dir,delfiles:[name],rec:false}));}catch(e){}try{if(redirect)redirect.Stop();}catch(e){}self._backupLogBusy=false;self.taskStatus(message);if(message!=='Журнал загружен.')area.value=message;}
    function send(m){redirect.sendText(JSON.stringify(m));}
    function query(){if(Date.now()-start>90000){finish('Время ожидания журнала истекло.');return;}try{send({action:'ls',reqid:230,path:dir});}catch(e){finish('Файловое соединение прервано.');}}
    var protocol=self.fileProtocol(function(raw){var m=raw;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m)return;if(Number(m.reqid)===230&&Array.isArray(m.dir)&&!downloading&&m.dir.some(function(x){return x.n===name;})){downloading=true;send({action:'download',sub:'start',id:downloadId,path:dir+'/'+name});}else if(m.action==='download'&&String(m.id)===String(downloadId)){if(m.sub==='start')send({action:'download',sub:'startack',id:downloadId});else if(m.sub==='cancel')finish('Не удалось получить журнал с компьютера.');}},function(data){
     if(ended||!downloading)return;var bytes;if(typeof data==='string'){bytes=new Uint8Array(data.length);for(var i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i)&255;}else if(data instanceof ArrayBuffer)bytes=new Uint8Array(data);else if(ArrayBuffer.isView(data))bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);else return;
     if(bytes.length<4){finish('Некорректный ответ файлового канала.');return;}size+=bytes.length-4;if(size>2097152){try{send({action:'download',sub:'cancel',id:downloadId});}catch(e){}finish('Ответ журнала слишком большой.');return;}parts.push(bytes.slice(4));if(!(bytes[3]&1)){send({action:'download',sub:'ack',id:downloadId});return;}
     try{var content=new Uint8Array(size),offset=0;parts.forEach(function(p){content.set(p,offset);offset+=p.length;});var result=JSON.parse(new TextDecoder('utf-8').decode(content));if(result.point!==point||result.status!=='ok'||!Array.isArray(result.files)){finish(result.message==='not_found'?'Задание или его файлы не найдены.':result.message==='ambiguous'?'Найдено несколько подходящих папок; проверьте конфигурацию.':'Не удалось прочитать журналы на компьютере.');return;}var text='Точка: '+point+'\n';['backup_info.log','backup_error.log'].forEach(function(name){var matches=result.files.filter(function(x){return x&&x.name===name;});if(matches.length!==1)throw Error('Invalid log result');var item=matches[0];text+='\n--- '+name+' ---\n';if(item.state==='missing')text+='Файл ещё не создан.\n';else if(item.state==='unavailable')text+='Файл недоступен для чтения.\n';else if(item.state==='ok'&&typeof item.text==='string')text+=(item.truncated?'[Показан конец файла]\n':'')+(item.text||'(файл пуст)')+'\n';else throw Error('Invalid log result');});area.value=text;area.scrollTop=area.scrollHeight;finish('Журнал загружен.');}catch(e){finish('Не удалось обработать журнал.');}
    });
    try{redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);try{meshserver.send({action:'runcommands',nodeids:[node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded,responseid:responseId});query();interval=setInterval(query,3000);}catch(e){finish('Не удалось запросить журнал.');}}else if(state===0&&!ended)finish('Файловое соединение прервано.');};timer=setTimeout(function(){finish('Не удалось подключиться к компьютеру.');},30000);redirect.Start(node);}catch(e){finish('Не удалось подключиться к компьютеру.');}
   },
   readInstallLog:function(node){
    var area=document.getElementById('restic-journal');if(!area)return;var redirect,done=false,timer,id=Math.floor(Math.random()*1000000000),parts=[],size=0;
    function finish(error){if(done)return;done=true;clearTimeout(timer);try{redirect.Stop();}catch(e){}if(error)area.value+='\n'+error+'\n';}
    function send(m){redirect.sendText(JSON.stringify(m));}
    var protocol=window.ResticPlugin.fileProtocol(function(raw){var m=raw;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||m.action!=='download'||String(m.id)!==String(id))return;if(m.sub==='start')send({action:'download',sub:'startack',id:id});else if(m.sub==='cancel')finish('Журнал установщика не найден или недоступен. Предыдущие версии его не сохраняли.');},function(data){if(done)return;var bytes;if(typeof data==='string'){bytes=new Uint8Array(data.length);for(var i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i)&255;}else if(data instanceof ArrayBuffer)bytes=new Uint8Array(data);else if(ArrayBuffer.isView(data))bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);else return;if(bytes.length<4){finish('Ошибка чтения журнала.');return;}size+=bytes.length-4;if(size>1024*1024){send({action:'download',sub:'cancel',id:id});finish('Журнал превышает допустимый размер.');return;}parts.push(bytes.slice(4));if(bytes[3]&1){var content=new Uint8Array(size),offset=0;parts.forEach(function(part){content.set(part,offset);offset+=part.length;});area.value+='\n--- Последний журнал установки ---\n'+new TextDecoder('utf-8').decode(content)+'\n';area.scrollTop=area.scrollHeight;finish();}else send({action:'download',sub:'ack',id:id});});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){send({action:'download',sub:'start',id:id,path:'C:/Windows/System32/config/systemprofile/AppData/Local/Temp/ResticMesh-install.log'});}else if(state===0&&!done)finish('Файловое соединение для журнала прервано.');};timer=setTimeout(function(){finish('Превышено время ожидания журнала.');},30000);try{redirect.Start(node);}catch(e){finish('Не удалось открыть журнал: '+e.message);}
   },
   check:function(node){
    var result=document.getElementById('restic-check-result');if(!result)return;result.textContent='Проверка…';
    var dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),prefix='restic-check-'+id, marker=(dir+'/'+prefix).replace(/\//g,'\\');
    var script="$ErrorActionPreference='Stop';$m='"+marker+"';try{if(-not (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue)){throw 'scheduler unavailable'};$dirs=@();if(Test-Path 'C:\\restic'){ $dirs+=Get-Item 'C:\\restic';$dirs+=Get-ChildItem 'C:\\restic' -Directory };$installed=0;$scheduled=0;foreach($d in $dirs){$c=Join-Path $d.FullName 'config.json';$b=Join-Path $d.FullName 'backup.ps1';$r=Join-Path $d.FullName 'restic.exe';if((Test-Path $c) -and (Test-Path $b) -and (Test-Path $r)){$v=Get-Content -LiteralPath $c -Raw -Encoding UTF8 | ConvertFrom-Json;if($v.User -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$'){throw 'invalid configuration'};$installed++;$t=Get-ScheduledTask -TaskName ('ResticBackup_'+$v.User) -ErrorAction SilentlyContinue;if($t -and $t.State -ne 'Disabled' -and @($t.Actions | Where-Object { $_.Arguments -like ('*'+$b+'*') }).Count -gt 0){$scheduled++}}};New-Item -ItemType File -Force -Path ($m+'-'+$installed+'-'+$scheduled+'.ok') | Out-Null}catch{New-Item -ItemType File -Force -Path ($m+'.failed') | Out-Null}";
    var encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join(''));
    var redirect,ended=false,interval,timer,start=Date.now();
    function finish(msg){if(ended)return;ended=true;clearInterval(interval);clearTimeout(timer);try{redirect.Stop();}catch(e){}var field=document.getElementById('restic-check-result');if(field)field.textContent=msg;}
    function query(){if(Date.now()-start>60000){finish('Не удалось получить результат проверки.');return;}try{redirect.sendText(JSON.stringify({action:'ls',reqid:42,path:dir}));}catch(e){finish('Файловое соединение прервано.');}}
    var protocol=CreateRemoteFiles(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||Number(m.reqid)!==42||!Array.isArray(m.dir))return;var hit=m.dir.find(function(x){return x.n===prefix+'.failed'||(x.n.indexOf(prefix+'-')===0&&/^-\d+-\d+\.ok$/.test(x.n.slice(prefix.length)));});if(!hit)return;try{redirect.sendText(JSON.stringify({action:'rm',reqid:43,path:dir,delfiles:[hit.n],rec:false}));}catch(e){}if(hit.n===prefix+'.failed'){finish('Ошибка проверки на компьютере. Проверьте права агента и доступность планировщика.');return;}var counts=hit.n.slice(prefix.length).match(/^-(\d+)-(\d+)\.ok$/),installed=Number(counts[1]),scheduled=Number(counts[2]);finish(installed===0?'Установка Restic не обнаружена.':'Установлено точек: '+installed+'. Включённых заданий с правильным скриптом: '+scheduled+'.');});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);meshserver.send({action:'runcommands',nodeids:[node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded});query();interval=setInterval(query,3000);}else if(state===0&&!ended)finish('Не удалось подключить файловый канал.');};timer=setTimeout(function(){finish('Не удалось подключить файловый канал.');},30000);try{redirect.Start(node);}catch(e){finish('Не удалось начать проверку: '+e.message);}
   },
   fail:function(error){if(this.bulk&&/unknown|неизвест|не подтвержден|время ожидания/i.test(error)){this.bulk.stop=true;this.bulkBlocked=true;}clearTimeout(this.timer);this.busy=false;this.parts=[];this.status('Ошибка: '+error);try{this.send('cancel');}catch(e){}if(this.bulk)this.bulkDone('Ошибка: '+error);},
   chunk:function(m){if(!this.busy)return;if(m.error){this.fail(m.error);return;}if(m.ready){this.send('next');return;}if(typeof m.data!=='string'){this.fail('Некорректный ответ сервера.');return;}var s=atob(m.data),a=new Uint8Array(s.length);for(var i=0;i<s.length;i++)a[i]=s.charCodeAt(i);this.parts.push(a);this.status('Получение пакета: '+Math.round(100*m.offset/m.total)+'%');if(!m.done){this.send('next');return;}clearTimeout(this.timer);var file=new Blob(this.parts,{type:'application/octet-stream'});this.parts=[];this.upload(file);},
   upload:function(file){
    var self=this,dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),name='restic-'+id+'.exe',offset=0,done=false,redirect,timer;
    function finish(err){if(done)return;done=true;clearTimeout(timer);if(err){try{redirect.sendText(JSON.stringify({action:'rm',reqid:9,path:dir,delfiles:[name],rec:false}));}catch(e){}}try{redirect.Stop();}catch(e){}if(err)self.fail(err);else self.run(dir,name,id);}
    function touch(){clearTimeout(timer);timer=setTimeout(function(){finish('Превышено время передачи файла.');},60000);}
    function send(m){redirect.sendText(JSON.stringify(m));}
    function next(){if(offset>=file.size){send({action:'uploaddone',reqid:1});return;}var reader=new FileReader();reader.onerror=function(){finish('Не удалось прочитать пакет.');};reader.onload=function(){var bytes=new Uint8Array(reader.result);if(bytes.length&&(bytes[0]===0||bytes[0]===123)){var frame=new Uint8Array(bytes.length+1);frame.set(bytes,1);redirect.send(frame);}else redirect.send(bytes);offset+=bytes.length;self.status('Передача на компьютер: '+Math.round(offset*100/file.size)+'%');touch();};reader.readAsArrayBuffer(file.slice(offset,Math.min(offset+65536,file.size)));}
    var protocol=CreateRemoteFiles(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||Number(m.reqid)!==1)return;touch();if(m.action==='uploadstart'||m.action==='uploadack')next();else if(m.action==='uploaddone')finish();else if(m.action==='uploaderror')finish('Агент не смог записать пакет. Проверьте права SYSTEM.');});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){touch();send({action:'upload',reqid:1,path:dir,name:name,size:file.size});}else if(state===0&&!done)finish('Файловое соединение прервано.');};touch();try{redirect.Start(self.node);}catch(e){finish(e.message);}
   },
   markInstalled:function(nodeid){
    var self=this,node=typeof getNodeFromId==='function'?getNodeFromId(nodeid):null;if(!node||node._id!==nodeid){self.status('Установка завершена, но описание не обновлено: устройство не найдено.');return;}var desc=typeof node.desc==='string'?node.desc:'';if(/(^|[\s,;|])restic(?=$|[\s,;|])/i.test(desc)){self.status('Установка завершена. Отметка Restic уже есть в описании.');return;}var next=desc?desc+'; Restic':'Restic';if(next.length>64){self.status('Установка завершена, но отметка не добавлена: описание слишком длинное.');return;}try{meshserver.send({action:'changedevice',nodeid:nodeid,desc:next});}catch(e){self.status('Установка завершена, но не удалось отправить отметку в описание.');return;}self.status('Установка завершена. Добавление отметки Restic в описание…');var tries=0,timer=setInterval(function(){var current=getNodeFromId(nodeid);if(current&&current.desc===next){clearInterval(timer);self.status('Установка завершена. Отметка Restic добавлена в описание.');}else if(++tries>=15){clearInterval(timer);self.status('Установка завершена, но добавление отметки Restic не подтверждено.');}},1000);
   },
   discoverInstalledUser:function(node,cb){
    var self=this;
    var dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),prefix='restic-uid-'+id,marker=(dir+'/'+prefix).replace(/\//g,'\\');
    var script="$ErrorActionPreference='Stop';$m='"+marker+"';try{$dirs=@();if(Test-Path 'C:\\restic'){if(Test-Path 'C:\\restic\\config.json'){$dirs+=Get-Item 'C:\\restic'};$dirs+=Get-ChildItem 'C:\\restic' -Directory};$users=@();foreach($d in $dirs){$c=Join-Path $d.FullName 'config.json';if(Test-Path -LiteralPath $c){$v=Get-Content -LiteralPath $c -Raw -Encoding UTF8 | ConvertFrom-Json;if($v.User -match '^[A-Za-z0-9][A-Za-z0-9._-]*$'){$users+=$v.User}}};if($users.Count -eq 0){throw 'not_installed'};[IO.File]::WriteAllText($m+'.ok',$users[0],[Text.Encoding]::UTF8)}catch{[IO.File]::WriteAllText($m+'.err',$_.Exception.Message,[Text.Encoding]::UTF8)}";
    var encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join(''));
    var redirect,ended=false,interval,timer,start=Date.now();
    function done(user,errMsg){if(ended)return;ended=true;clearInterval(interval);clearTimeout(timer);try{redirect.Stop();}catch(e){}cb(user,errMsg);}
    function query(){if(Date.now()-start>60000){done(null,'Таймаут поиска User на компьютере.');return;}try{redirect.sendText(JSON.stringify({action:'ls',reqid:91,path:dir}));}catch(e){done(null,'Файловое соединение прервано.');}}
    var downloadId=Math.floor(Math.random()*1000000000),dlParts=[],dlSize=0,dlStarted=false,dlName='';
    var protocol=self.fileProtocol(function(raw){
     var m=raw;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}
     if(!m)return;
     if(Number(m.reqid)===91&&Array.isArray(m.dir)&&!dlStarted){
      var hit=m.dir.find(function(x){return x.n===prefix+'.ok'||x.n===prefix+'.err';});
      if(!hit)return;
      dlStarted=true;dlName=hit.n;
      redirect.sendText(JSON.stringify({action:'download',sub:'start',id:downloadId,path:dir+'/'+dlName}));
     }else if(m.action==='download'&&String(m.id)===String(downloadId)){
      if(m.sub==='start')redirect.sendText(JSON.stringify({action:'download',sub:'startack',id:downloadId}));
      else if(m.sub==='cancel')done(null,'Не удалось прочитать результат с компьютера.');
     }
    },function(data){
     if(ended||!dlStarted)return;
     var bytes;if(typeof data==='string'){bytes=new Uint8Array(data.length);for(var i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i)&255;}else if(data instanceof ArrayBuffer)bytes=new Uint8Array(data);else if(ArrayBuffer.isView(data))bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);else return;
     if(bytes.length<4){done(null,'Ошибка чтения ответа.');return;}
     dlSize+=bytes.length-4;dlParts.push(bytes.slice(4));
     if(!(bytes[3]&1)){redirect.sendText(JSON.stringify({action:'download',sub:'ack',id:downloadId}));return;}
     ended=true;clearInterval(interval);clearTimeout(timer);
     try{redirect.sendText(JSON.stringify({action:'rm',reqid:92,path:dir,delfiles:[dlName],rec:false}));}catch(e){}
     try{redirect.Stop();}catch(e){}
     var content=new Uint8Array(dlSize),off=0;dlParts.forEach(function(p){content.set(p,off);off+=p.length;});
     var txt=new TextDecoder('utf-8').decode(content).replace(/^\uFEFF/,'').trim();
     if(dlName.endsWith('.err')){
      cb(null,txt==='not_installed'?'На компьютере не найден C:\\restic\\<User>\\config.json.':'Ошибка: '+txt);
      return;
     }
     cb(txt,null);
    });
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);
    redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);meshserver.send({action:'runcommands',nodeids:[node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded});query();interval=setInterval(query,2000);}else if(state===0&&!ended)done(null,'Файловое соединение прервано.');};
    timer=setTimeout(function(){done(null,'Не удалось подключить файловый канал.');},30000);
    try{redirect.Start(node);}catch(e){done(null,'Ошибка: '+e.message);}
   },
   installActiveAgent:function(node,nodeName,form){
    var self=this;if(self.busy){alert('Дождитесь завершения текущей операции.');return;}
    var controlUrl=form.elements.controlUrl&&form.elements.controlUrl.value.trim();
    if(!controlUrl){var panel=document.getElementById('restic-agent-panel');if(panel)panel.hidden=false;self.status('Укажите адрес панели управления в разделе «Сервер агента».');return;}
    var enrollKey=form.elements.controlEnrollKey&&form.elements.controlEnrollKey.value.trim();
    if(!enrollKey){var panel=document.getElementById('restic-agent-panel');if(panel)panel.hidden=false;self.status('Укажите ключ интеграции (ENROLL_API_KEY) в разделе «Сервер агента».');return;}
    self.flushSave(form);
    self.busy=true;self.node=node;self.parts=[];self._agentInstallMode=true;
    self.status('Поиск установленного User в C:\\restic на компьютере…');
    self.discoverInstalledUser(node,function(txt,errMsg){
     if(errMsg){self.busy=false;self._agentInstallMode=false;self.status(errMsg);return;}
     self.status('Найден User: '+txt+'. Загрузка установщика агента с сервера…');
     self.timer=setTimeout(function(){self.fail('Таймаут загрузки установщика агента.');},60000);
     self.send('fetchAgentInstaller',{id:txt,controlUrl:controlUrl,enrollKey:enrollKey});
    });
   },
   run:function(dir,name,id){
    var self=this, isAgent=Boolean(self._agentInstallMode); self._agentInstallMode=false;
    self.status(isAgent?'Установщик агента передан. Тихая установка службы…':'Пакет передан. Запуск установки…');
    var exe=(dir+'/'+name).replace(/\//g,'\\'), marker=(dir+'/restic-'+id).replace(/\//g,'\\');
    var args=isAgent?"":" -ArgumentList 'initialize'";
    var script="$p='"+exe+"';$m='"+marker+"';$l=Join-Path (Split-Path $p) 'ResticMesh-install.log';$o=$m+'.out';$e=$m+'.err';$c=1;$t='Installation started: '+(Get-Date).ToString('s')+[Environment]::NewLine;try{[IO.File]::WriteAllText($l,$t,[Text.Encoding]::UTF8);$proc=Start-Process -FilePath $p"+args+" -Wait -PassThru -NoNewWindow -RedirectStandardOutput $o -RedirectStandardError $e;$c=$proc.ExitCode;$t+='Exit code: '+$c+[Environment]::NewLine;foreach($f in @($o,$e)){if(Test-Path -LiteralPath $f){$t+=[IO.File]::ReadAllText($f,[Text.Encoding]::Default)+[Environment]::NewLine}}}catch{$t+='Error: '+($_ | Out-String)}finally{[IO.File]::WriteAllText($l,$t,[Text.Encoding]::UTF8);Remove-Item -LiteralPath $p,$o,$e -Force -ErrorAction SilentlyContinue};if($c -eq 0){New-Item -ItemType File -Force -Path ($m+'.ok') | Out-Null}else{New-Item -ItemType File -Force -Path ($m+'.failed') | Out-Null}";
    var encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join(''));
    try{meshserver.send({action:'runcommands',nodeids:[self.node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded});}catch(e){self.fail(e.message);return;}
    var redirect,ended=false,start=Date.now(),interval,timer;
    function finish(msg){if(ended)return;ended=true;clearInterval(interval);clearTimeout(timer);try{redirect.Stop();}catch(e){}self.busy=false;self.status(msg);if(self.bulk){if(/неизвестен|неизвестно|не подтвержден/i.test(msg)){self.bulk.stop=true;self.bulkBlocked=true;}self.bulkDone(msg);}}
    function query(){if(Date.now()-start>600000){finish('Результат неизвестен: время ожидания истекло. Проверьте терминал и журналы на компьютере.');return;}try{redirect.sendText(JSON.stringify({action:'ls',reqid:2,path:dir}));}catch(e){finish('Результат неизвестен: файловое соединение прервано.');}}
    var protocol=CreateRemoteFiles(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||Number(m.reqid)!==2||!Array.isArray(m.dir))return;var ok='restic-'+id+'.ok',bad='restic-'+id+'.failed';var hit=m.dir.find(function(x){return x.n===ok||x.n===bad;});if(hit){try{redirect.sendText(JSON.stringify({action:'rm',reqid:3,path:dir,delfiles:[hit.n],rec:false}));}catch(e){}finish(hit.n===ok?'Установка завершена успешно. Проверьте первый бекап.':'Установка завершилась с ошибкой. Откройте журнал.');if(hit.n===ok)self.markInstalled(self.node);if(hit.n===bad){var panel=document.getElementById('restic-log-panel');if(panel)panel.hidden=false;self.readInstallLog(self.node);}}});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);query();interval=setInterval(query,5000);}else if(state===0&&!ended)finish('Результат неизвестен: файловое соединение прервано.');};timer=setTimeout(function(){finish('Результат неизвестен: не удалось подключить файловый канал.');},30000);try{redirect.Start(self.node);}catch(e){finish('Результат неизвестен: '+e.message);}
   }
  };window.ResticPlugin.inject();
 };
 obj.onDeviceRefreshEnd=function(){if(window.ResticPlugin)window.ResticPlugin.inject();};
 obj.onPackageChunk=function(server,message){var m=message||server;if(window.ResticPlugin)window.ResticPlugin.chunk(m);};
 obj.onSettings=function(server,message){var m=message||server;if(window.ResticPlugin)window.ResticPlugin.settings(m);};
 obj.onVault=function(server,message){var m=message||server;if(window.ResticPlugin)window.ResticPlugin.vaultResult(m);};
 return obj;
};
module.exports.restic=module.exports;
