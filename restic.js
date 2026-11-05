'use strict';
const {build,validate}=require('./builder');
const vk=require('./vk-prefix');
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const vault=require('./vault').createVault();
module.exports=function(parent){
 const obj={}; const jobs=new WeakMap();
 const settingsFields=['User','S3Endpoint','S3Region','S3Bucket','S3Prefix','S3AccessKeyId','S3SecretAccessKey','Password','SourcePath','UploadLimitKbps','MinFreeHddGb','RetentionFullCount','RetentionIncrementalCount','VaultClientId','VaultClientSecret'];
 const verified=new WeakMap(),pending=new WeakSet();
 obj.exports=['onWebUIStartupEnd','onDeviceRefreshEnd','onPackageChunk','onSettings','onVault'];
 obj.serveraction=function(cmd,client){
  if(!client || !client.user || ![0xffffffff,-1].includes(client.user.siteadmin)) { if(client && client.send) client.send({action:'plugin',plugin:'restic',method:(cmd.pluginaction==='loadSettings'||cmd.pluginaction==='saveSettings')?'onSettings':(cmd.pluginaction==='unlockVault'||cmd.pluginaction==='saveVault')?'onVault':'onPackageChunk',error:'Требуются полные права администратора MeshCentral.'}); return; }
  const reply=(m)=>client.send(Object.assign({action:'plugin',plugin:'restic',method:'onPackageChunk'},m));
  const settingsReply=(m)=>client.send(Object.assign({action:'plugin',plugin:'restic',method:'onSettings'},m));
  const vaultReply=(m)=>client.send(Object.assign({action:'plugin',plugin:'restic',method:'onVault'},m));
  try {
   if(cmd.pluginaction==='unlockVault'||cmd.pluginaction==='saveVault'){
    if(pending.has(client))throw Error('Another vault request is in progress');pending.add(client);
    if(cmd.pluginaction==='unlockVault'){
     verified.delete(client);vault.unlock(client,{id:cmd.clientId,secret:cmd.clientSecret},cmd.master).then(()=>vaultReply({unlocked:true})).catch(e=>vaultReply({error:e.message})).finally(()=>pending.delete(client));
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
     settingsReply({settings:filtered});
    }else{
     if(!cmd.settings||typeof cmd.settings!=='object')throw Error('Invalid settings');
     const values={};for(const key of settingsFields){const value=cmd.settings[key];if(typeof value!=='string'||value.length>4096)throw Error('Invalid settings');values[key]=value;}
     fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.chmodSync(directory,0o700);
     const temporary=path.join(directory,crypto.randomBytes(16).toString('hex')+'.tmp');
     try{fs.writeFileSync(temporary,JSON.stringify(values),{mode:0o600,flag:'wx'});fs.renameSync(temporary,filename);}finally{try{fs.unlinkSync(temporary);}catch(e){}}
     settingsReply({saved:true,automatic:cmd.automatic===true});
    }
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
   } else if(cmd.pluginaction==='cancel'){jobs.delete(client);}
  }catch(e){if(cmd.pluginaction==='loadSettings'||cmd.pluginaction==='saveSettings')settingsReply({error:e.message});else if(cmd.pluginaction==='unlockVault'||cmd.pluginaction==='saveVault')vaultReply({error:e.message});else{jobs.delete(client);reply({error:e.message});}}
 };
 obj.onWebUIStartupEnd=function(){
  if(window.ResticPlugin)return;
  var style=document.createElement('style');style.id='restic-ui-style';style.textContent=`
   .restic-primary,#restic-overlay .restic-primary{background:#1769f5;color:#fff;border:1px solid #1769f5;border-radius:3px;padding:7px 12px;cursor:pointer;font:inherit}
   .restic-primary:hover,#restic-overlay .restic-primary:hover{background:#0758d8}
   #restic-overlay{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(14,25,43,.58);box-sizing:border-box}
   #restic-form{box-sizing:border-box;width:min(1280px,100%);max-height:calc(100vh - 36px);overflow:auto;background:#fff;color:#202a35;border-radius:7px;box-shadow:0 16px 48px #0005;font:14px Arial,sans-serif}
   #restic-form *{box-sizing:border-box} #restic-form .restic-header{padding:16px 22px 12px;border-bottom:1px solid #dfe5ed;display:flex;align-items:center;justify-content:space-between;gap:16px}
   #restic-form h2{margin:0;font-size:20px} #restic-node{margin:5px 0 0;color:#5c6a7a;font-size:13px}
   #restic-form .restic-columns{display:grid;grid-template-columns:1.05fr 1fr 1fr;gap:16px;padding:14px 22px 10px}
   #restic-form .restic-card{min-width:0;margin:0;padding:12px 14px;border:1px solid #dfe5ed;border-radius:5px;background:#f8fafc}
   #restic-form .restic-card h3{margin:0 0 10px;font-size:15px;color:#23354a} #restic-form label{display:block;margin:0 0 7px;color:#334155;font-size:12px;font-weight:600}
   #restic-form input{display:block;width:100%;height:30px;margin:3px 0 0;padding:5px 8px;border:1px solid #b9c4d2;border-radius:3px;background:#fff;color:#202a35;font:13px Arial,sans-serif}
   #restic-form input:focus{outline:2px solid #90bcff;outline-offset:0;border-color:#1769f5} #restic-form input[readonly]{background:#eef2f7;color:#526274}
   #restic-form .restic-row{display:grid;grid-template-columns:1fr 1fr;gap:8px} #restic-form .restic-input-action{display:flex;align-items:end;gap:6px} #restic-form .restic-input-action label{flex:1;min-width:0}
   #restic-form button:not(.restic-primary){background:#fff;color:#285580;border:1px solid #b9c9dc;border-radius:3px;padding:6px 9px;cursor:pointer;font:13px Arial,sans-serif} #restic-form button:not(.restic-primary):hover{background:#edf4ff}
   #restic-form .restic-input-action button{height:30px;margin-bottom:7px;white-space:nowrap} #restic-form .restic-note{color:#64748b;font-size:12px;line-height:1.35;margin:8px 0 0}
   #restic-form .restic-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 22px;border-bottom:1px solid #e5eaf0} #restic-check-result{margin:0;color:#526274;font-size:12px}
   #restic-tasks-panel{padding:8px 22px;background:#f8fafc;border-bottom:1px solid #e5eaf0} #restic-tasks-panel select{max-width:100%;padding:5px;border:1px solid #b9c4d2;border-radius:3px} #restic-tasks-status{margin:6px 0;color:#526274;font-size:12px}
   #restic-form .restic-footer{padding:10px 22px 14px;border-top:1px solid #e5eaf0;display:flex;align-items:center;gap:8px;flex-wrap:wrap} #restic-status{flex:1;min-width:180px;margin:0;color:#40536b;font-size:12px}
   #restic-log-panel{padding:0 22px 10px} #restic-journal{width:100%;height:110px;resize:vertical;padding:8px;border:1px solid #b9c4d2;border-radius:3px;font:12px monospace}
   @media(max-width:900px){#restic-form .restic-columns{grid-template-columns:1fr 1fr}#restic-form .restic-vault{grid-column:1/-1}}
   @media(max-width:600px){#restic-overlay{padding:8px}#restic-form{max-height:calc(100vh - 16px)}#restic-form .restic-columns{grid-template-columns:1fr}#restic-form .restic-vault{grid-column:auto}#restic-form .restic-header,#restic-form .restic-columns,#restic-form .restic-controls,#restic-form .restic-footer{padding-left:14px;padding-right:14px}}
  `;document.head.appendChild(style);
  window.ResticPlugin={
   send:function(action,extra){meshserver.send(Object.assign({action:'plugin',plugin:'restic',pluginaction:action},extra||{}));},
   status:function(t){var e=document.getElementById('restic-status');if(e)e.textContent=t;var log=document.getElementById('restic-journal');if(log){log.value+='['+new Date().toLocaleTimeString()+'] '+t+'\n';log.scrollTop=log.scrollHeight;}},
   inject:function(){var target=document.getElementById('p10info');if(!target||document.getElementById('restic-open'))return;var b=document.createElement('button');b.id='restic-open';b.textContent='Настроить бекап';b.className='restic-primary';b.style.margin='8px 8px 12px';b.onclick=this.open.bind(this);target.insertBefore(b,target.firstChild);},
   open:function(){
    if(document.getElementById('restic-overlay'))return;
    var n=window.currentNode;if(!n || !n._id){alert('Откройте карточку компьютера.');return;}
    var overlay=document.createElement('div');overlay.id='restic-overlay';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-labelledby','restic-title');
    overlay.innerHTML=`<form id="restic-form">
      <div class="restic-header"><div><h2 id="restic-title">Настроить резервное копирование</h2><p id="restic-node"></p></div></div>
      <div class="restic-controls"><button type="button" id="restic-check">Проверить установку и планировщик</button><button type="button" id="restic-manage">Управление заданиями</button><button type="button" id="restic-log">Журнал</button><p id="restic-check-result" role="status">Статус не проверен.</p></div>
      <div id="restic-tasks-panel" hidden><select id="restic-tasks" aria-label="Задание резервного копирования"></select> <button type="button" id="restic-tasks-refresh">Обновить список</button> <button type="button" id="restic-tasks-disable">Отключить</button> <button type="button" id="restic-tasks-delete">Удалить задание</button><p id="restic-tasks-status" role="status">Задания не загружены.</p></div>
      <div class="restic-columns">
        <section class="restic-card"><h3>Параметры бекапа</h3>
          <div class="restic-input-action"><label>Идентификатор точки<input name="user" required></label><button type="button" id="restic-use-name">Имя ПК</button></div>
          <div class="restic-input-action"><label>Пароль шифрования Restic<input name="password" type="password" required autocomplete="new-password"></label><button type="button" id="restic-password-generate">Создать</button></div>
          <label>Путь к базе на Windows<input name="source" required value="C:\\База розница\\1Cv8.1CD"></label>
          <div class="restic-row"><label>Лимит загрузки, КБ/с<input name="limit" type="number" min="1" value="350"></label><label>Свободно на диске, ГБ<input name="free" type="number" min="1" value="40"></label></div>
          <div class="restic-row"><label>Хранить циклов<input name="full" type="number" min="1" value="3"></label><label>Инкрементных запусков<input name="incremental" type="number" min="0" value="6"></label></div>
        </section>
        <section class="restic-card"><h3>Хранилище S3</h3>
          <label>Адрес S3<input name="endpoint" type="url" required placeholder="https://"></label>
          <div class="restic-row"><label>Регион<input name="region" required></label><label>Bucket<input name="bucket" required></label></div>
          <label>Префикс<input name="prefix" value="restic"></label><label>??????????? Access key VK<input name="access" required></label><label>??????????? Secret key VK<input name="secret" type="password" required autocomplete="new-password"></label>
          <p class="restic-note">Настройки подключения сохраняются автоматически для вашей учётной записи.</p>
        </section>
        <section class="restic-card restic-vault"><h3>Vaultwarden</h3>
          <label>Адрес<input value="https://vault.example.com/" readonly></label><label>Пользователь<input value="user@example.com" readonly></label>
          <label>API client_id<input name="vaultClientId"></label><label>API client_secret<input name="vaultClientSecret" type="password" autocomplete="off"></label>
          <label>Мастер-пароль<input name="vaultMaster" type="password" autocomplete="off"></label><button type="button" id="restic-vault-unlock">Разблокировать Vaultwarden</button>
          <p class="restic-note">Сессия действует 30 минут. Мастер-пароль не сохраняется.</p>
        </section>
      </div>
      <div id="restic-log-panel" hidden><textarea id="restic-journal" readonly aria-label="Журнал установки"></textarea></div>
      <div class="restic-footer"><p id="restic-status" role="status"></p><button type="button" id="restic-close">Закрыть</button><button type="button" id="restic-save">Сохранить настройки</button><button type="submit" class="restic-primary">Создать и установить</button></div>
    </form>`;
    document.body.appendChild(overlay);document.getElementById('restic-node').textContent='Компьютер: '+(n.name||n._id);var self=this;
    var form=document.getElementById('restic-form');form._resticDirty={};form._settingsLoaded=false;form.addEventListener('input',function(e){if(e.target.name&&e.target.name!=='vaultMaster'){form._resticDirty[e.target.name]=true;self.queueSave(form);}});
    document.getElementById('restic-log').onclick=function(){var section=document.getElementById('restic-log-panel');section.hidden=!section.hidden;if(!section.hidden)self.readInstallLog(n._id);};
    document.getElementById('restic-manage').onclick=function(){var panel=document.getElementById('restic-tasks-panel');panel.hidden=!panel.hidden;if(!panel.hidden)self.manageTasks(n._id,'list');};
    document.getElementById('restic-tasks-refresh').onclick=function(){self.manageTasks(n._id,'list');};
    document.getElementById('restic-tasks-disable').onclick=function(){self.taskAction(n._id,'disable');};
    document.getElementById('restic-tasks-delete').onclick=function(){self.taskAction(n._id,'delete');};
    document.getElementById('restic-use-name').onclick=function(){var value=self.transliterate(n.name||'');if(!value){self.status('Не удалось получить идентификатор из имени компьютера. Введите его вручную.');return;}if(form.elements.user.value&&!confirm('Заменить текущий идентификатор точки?'))return;form.elements.user.value=value;form._resticDirty.user=true;self.queueSave(form);self.status('Проверьте идентификатор: одинаковые имена могут совпасть.');};
    document.getElementById('restic-password-generate').onclick=function(){if(form.elements.password.value&&!confirm('Заменить текущий пароль шифрования? Для существующего хранилища нужен прежний пароль.'))return;var bytes=new Uint8Array(32);crypto.getRandomValues(bytes);var raw='';for(var i=0;i<bytes.length;i++)raw+=String.fromCharCode(bytes[i]);form.elements.password.value=btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');form._resticDirty.password=true;self.queueSave(form);self.status('Пароль создан. При установке он сохраняется в Vaultwarden.');};
    document.getElementById('restic-check').onclick=function(){self.check(n._id);};
    document.getElementById('restic-save').onclick=function(){if(!form._settingsLoaded){self.status('Дождитесь загрузки настроек.');return;}self.send('saveSettings',{settings:self.readSettings(form)});self.status('Сохранение настроек…');};
    document.getElementById('restic-vault-unlock').onclick=function(){var master=form.elements.vaultMaster.value;if(!master){self.status('Введите мастер-пароль Vaultwarden.');return;}self.status('Разблокировка Vaultwarden…');self.send('unlockVault',{clientId:form.elements.vaultClientId.value,clientSecret:form.elements.vaultClientSecret.value,master:master});form.elements.vaultMaster.value='';};
    self.send('loadSettings');
    document.getElementById('restic-close').onclick=function(){if(self.busy){alert('Дождитесь завершения операции.');return;}if(!form._settingsLoaded&&Object.keys(form._resticDirty).length){self.status('Не удалось загрузить настройки: сохранение изменений невозможно.');return;}self.flushSave(form);overlay.remove();};
    form.onsubmit=function(e){e.preventDefault();if(self.busy)return;var f=e.target;var node=n._id;if(!f._settingsLoaded){self.status('Дождитесь загрузки настроек перед установкой.');return;}if(!confirm('Сохранить пароль в Vaultwarden и установить бекап на выбранном компьютере?'))return;self.flushSave(f);self.busy=true;self.node=node;self.parts=[];self.status('Сохранение пароля точки в Vaultwarden…');self.timer=setTimeout(function(){self.fail('Сервер не ответил вовремя. Проверьте Restic_Backup перед повтором.');},120000);var config=self.readSettings(f);delete config.VaultClientId;delete config.VaultClientSecret;config.User=f.elements.user.value;config.StorageType='S3';self.pendingConfig=config;self.send('saveVault',{id:config.User,password:config.Password});};
   },
   settingNames:{User:'user',S3Endpoint:'endpoint',S3Region:'region',S3Bucket:'bucket',S3Prefix:'prefix',S3AccessKeyId:'access',S3SecretAccessKey:'secret',Password:'password',SourcePath:'source',UploadLimitKbps:'limit',MinFreeHddGb:'free',RetentionFullCount:'full',RetentionIncrementalCount:'incremental',VaultClientId:'vaultClientId',VaultClientSecret:'vaultClientSecret'},
   queueSave:function(form){var self=this;clearTimeout(form._saveTimer);form._saveTimer=setTimeout(function(){self.flushSave(form);},1000);},
   flushSave:function(form){if(!form._saveTimer)return;clearTimeout(form._saveTimer);form._saveTimer=null;if(!form._settingsLoaded){form._saveWaiting=true;return;}this.send('saveSettings',{settings:this.readSettings(form),automatic:true});},
   vaultResult:function(m){if(m.error){if(this.busy)this.fail(m.error);else this.status('Vaultwarden: '+m.error);return;}if(m.unlocked){this.status('Vaultwarden разблокирован на 30 минут.');return;}if(m.saved&&this.busy&&this.pendingConfig){this.status('Пароль сохранён. Создание пакета…');var config=this.pendingConfig;this.pendingConfig=null;this.send('build',{config:config});}},
   transliterate:function(name){var map={'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'};var out='';for(var ch of name.toLowerCase()){if(Object.prototype.hasOwnProperty.call(map,ch))out+=map[ch];else if(/[a-z0-9._-]/.test(ch))out+=ch;else out+='-';}out=out.replace(/-+/g,'-').replace(/^[^a-z0-9]+|[.\-_]+$/g,'');if(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(out))out='point-'+out;return out.slice(0,80).replace(/[.\-_]+$/g,'');},
   readSettings:function(form){var result={};for(var key in this.settingNames)result[key]=form.elements[this.settingNames[key]].value;return result;},
   settings:function(m){var form=document.getElementById('restic-form');if(!form)return;if(m.error){this.status('Ошибка настроек: '+m.error);return;}if(m.saved){if(!m.automatic)this.status('Настройки сохранены.');return;}if(m.settings){for(var key in this.settingNames){var field=this.settingNames[key];if(!form._resticDirty[field]&&typeof m.settings[key]==='string')form.elements[field].value=m.settings[key];}form._settingsLoaded=true;if(form._saveWaiting){form._saveWaiting=false;this.queueSave(form);}}},
   taskAction:function(node,action){var select=document.getElementById('restic-tasks');if(!select||!select.value){this.taskStatus('Выберите задание.');return;}var point=select.value,verb=action==='delete'?'удалить':'отключить',device=document.getElementById('restic-node');if(!confirm((device?device.textContent:'Компьютер: '+node)+'\nЗадание: ResticBackup_'+point+'\n\nВы уверены, что хотите '+verb+' это задание? Файлы и резервные копии сохранятся.'))return;this.manageTasks(node,action,point);},
   taskStatus:function(message){var e=document.getElementById('restic-tasks-status');if(e)e.textContent=message;},
   manageTasks:function(node,action,point){
    var self=this;if(self._tasksBusy){self.taskStatus('Дождитесь завершения предыдущей операции.');return;}if(['list','disable','delete'].indexOf(action)<0||(action!=='list'&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(point||'')))return;
    self._tasksBusy=true;self.taskStatus(action==='list'?'Получение списка заданий…':'Выполнение операции…');var dir='C:/Windows/System32/config/systemprofile/AppData/Local/Temp',id=Array.from(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join(''),prefix='restic-tasks-'+id,marker=(dir+'/'+prefix).replace(/\//g,'\\');
    var guard=String.raw`function Eligible($t){if($null -eq $t -or $t.TaskPath -ne '\' -or $t.TaskName -notmatch '^ResticBackup_([A-Za-z0-9][A-Za-z0-9._-]{0,99})$'){return $false};$u=$Matches[1];foreach($d in @((Join-Path 'C:\restic' $u),'C:\restic')){$c=Join-Path $d 'config.json';$b=Join-Path $d 'backup.ps1';$r=Join-Path $d 'restic.exe';if((Test-Path -LiteralPath $c) -and (Test-Path -LiteralPath $b) -and (Test-Path -LiteralPath $r)){$v=Get-Content -LiteralPath $c -Raw -Encoding UTF8 | ConvertFrom-Json;if($v.User -ceq $u -and @($t.Actions | Where-Object { $_.Execute -match '(?i)(^|\\)(powershell|pwsh)(\.exe)?$' -and $_.Arguments -match ('(?i)(?:^|\s)-file\s+"?'+[regex]::Escape($b)+'"?(?=\s|$)') }).Count -gt 0){return $true}}};return $false};`;
    var body;if(action==='list'){body="$tasks=@(Get-ScheduledTask -TaskPath '\\' -TaskName 'ResticBackup_*' -ErrorAction SilentlyContinue);foreach($t in $tasks){if(Eligible $t){$u=$t.TaskName.Substring(13);$encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($u)).TrimEnd('=').Replace('+','-').Replace('/','_');$state=[string]$t.State;if($state -notmatch '^(Ready|Running|Disabled|Queued|Unknown)$'){$state='Unknown'};New-Item -ItemType File -Force -Path ($m+'.item-'+$encoded+'-'+$state) | Out-Null}};New-Item -ItemType File -Force -Path ($m+'.done') | Out-Null";}else{body="$t=Get-ScheduledTask -TaskPath '\\' -TaskName 'ResticBackup_"+point+"' -ErrorAction SilentlyContinue;if(-not (Eligible $t)){New-Item -ItemType File -Force -Path ($m+'.missing') | Out-Null}elseif($t.State -in @('Running','Queued')){New-Item -ItemType File -Force -Path ($m+'.running') | Out-Null}else{"+(action==='disable'?"Disable-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null":"if($t.State -ne 'Disabled'){Disable-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null};$t=Get-ScheduledTask -TaskPath '\\' -TaskName $t.TaskName -ErrorAction Stop;if(($t.State -in @('Running','Queued')) -or (-not (Eligible $t))){throw 'Task changed or is running'};Unregister-ScheduledTask -InputObject $t -Confirm:$false -ErrorAction Stop")+";New-Item -ItemType File -Force -Path ($m+'.changed') | Out-Null}";}
    var script="$ErrorActionPreference='Stop';$m='"+marker+"';"+guard+"try{"+body+"}catch{New-Item -ItemType File -Force -Path ($m+'.error') | Out-Null}";
    var encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join('')),redirect,ended=false,timer,interval,start=Date.now();
    function finish(message){if(ended)return;ended=true;clearTimeout(timer);clearInterval(interval);try{redirect.Stop();}catch(e){}self._tasksBusy=false;self.taskStatus(message);}
    function query(){if(Date.now()-start>60000){finish('Результат неизвестен: время ожидания истекло. Обновите список перед повтором.');return;}try{redirect.sendText(JSON.stringify({action:'ls',reqid:91,path:dir}));}catch(e){finish('Результат неизвестен: файловое соединение прервано.');}}
    var protocol=CreateRemoteFiles(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||Number(m.reqid)!==91||!Array.isArray(m.dir))return;var hits=m.dir.filter(function(x){return x.n.indexOf(prefix+'.')===0;});var terminal=hits.find(function(x){return /\.(done|changed|missing|running|error)$/.test(x.n);});if(!terminal)return;try{redirect.sendText(JSON.stringify({action:'rm',reqid:92,path:dir,delfiles:hits.map(function(x){return x.n;}),rec:false}));}catch(e){}var code=terminal.n.slice(prefix.length+1);if(code==='done'){var select=document.getElementById('restic-tasks');if(!select){finish('Окно закрыто.');return;}select.replaceChildren();hits.forEach(function(x){var match=x.n.match(/\.item-([A-Za-z0-9_-]+)-(Ready|Running|Disabled|Queued|Unknown)$/);if(!match)return;try{var value=atob(match[1].replace(/-/g,'+').replace(/_/g,'/'));if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value))return;var opt=document.createElement('option');opt.value=value;opt.textContent='ResticBackup_'+value+' — '+match[2];select.appendChild(opt);}catch(e){}});finish(select.options.length?'Выберите задание.':'Подходящие задания Restic не найдены.');}else if(code==='changed'){finish(action==='delete'?'Задание удалено. Файлы и резервные копии сохранены.':'Задание отключено.');self.manageTasks(node,'list');}else if(code==='running')finish('Задание выполняется. Дождитесь завершения и повторите.');else if(code==='missing')finish('Задание не найдено или его конфигурация изменилась. Обновите список.');else finish('Ошибка планировщика или недостаточно прав.');});
    redirect=CreateAgentRedirect(meshserver,protocol,serverPublicNamePort,authCookie,authRelayCookie,domainUrl);redirect.onStateChanged=function(x,state){if(state===3){clearTimeout(timer);try{meshserver.send({action:'runcommands',nodeids:[node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded});query();interval=setInterval(query,3000);}catch(e){finish('Не удалось отправить команду.');}}else if(state===0&&!ended)finish('Результат неизвестен: файловое соединение прервано.');};timer=setTimeout(function(){finish('Не удалось подключить файловый канал.');},30000);try{redirect.Start(node);}catch(e){finish('Не удалось подключиться к компьютеру.');}
   },
   readInstallLog:function(node){
    var area=document.getElementById('restic-journal');if(!area)return;var redirect,done=false,timer,id=Math.floor(Math.random()*1000000000),parts=[],size=0;
    function finish(error){if(done)return;done=true;clearTimeout(timer);try{redirect.Stop();}catch(e){}if(error)area.value+='\n'+error+'\n';}
    function send(m){redirect.sendText(JSON.stringify(m));}
    var protocol=CreateRemoteFiles(function(raw){var m=raw;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||m.action!=='download'||String(m.id)!==String(id))return;if(m.sub==='start')send({action:'download',sub:'startack',id:id});else if(m.sub==='cancel')finish('Журнал установщика не найден или недоступен. Предыдущие версии его не сохраняли.');},function(data){if(done)return;var bytes;if(typeof data==='string'){bytes=new Uint8Array(data.length);for(var i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i)&255;}else if(data instanceof ArrayBuffer)bytes=new Uint8Array(data);else if(ArrayBuffer.isView(data))bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);else return;if(bytes.length<4){finish('Ошибка чтения журнала.');return;}size+=bytes.length-4;if(size>1024*1024){send({action:'download',sub:'cancel',id:id});finish('Журнал превышает допустимый размер.');return;}parts.push(bytes.slice(4));if(bytes[3]&1){var content=new Uint8Array(size),offset=0;parts.forEach(function(part){content.set(part,offset);offset+=part.length;});area.value+='\n--- Последний журнал установки ---\n'+new TextDecoder('utf-8').decode(content)+'\n';area.scrollTop=area.scrollHeight;finish();}else send({action:'download',sub:'ack',id:id});});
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
   fail:function(error){clearTimeout(this.timer);this.busy=false;this.parts=[];this.status('Ошибка: '+error);try{this.send('cancel');}catch(e){}},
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
   run:function(dir,name,id){
    var self=this;self.status('Пакет передан. Запуск установки…');
    var exe=(dir+'/'+name).replace(/\//g,'\\'), marker=(dir+'/restic-'+id).replace(/\//g,'\\');
    var script="$p='"+exe+"';$m='"+marker+"';$l=Join-Path (Split-Path $p) 'ResticMesh-install.log';$o=$m+'.out';$e=$m+'.err';$c=1;$t='Installation started: '+(Get-Date).ToString('s')+[Environment]::NewLine;try{[IO.File]::WriteAllText($l,$t,[Text.Encoding]::UTF8);$proc=Start-Process -FilePath $p -ArgumentList 'initialize' -Wait -PassThru -NoNewWindow -RedirectStandardOutput $o -RedirectStandardError $e;$c=$proc.ExitCode;$t+='Exit code: '+$c+[Environment]::NewLine;foreach($f in @($o,$e)){if(Test-Path -LiteralPath $f){$t+=[IO.File]::ReadAllText($f,[Text.Encoding]::Default)+[Environment]::NewLine}}}catch{$t+='Error: '+($_ | Out-String)}finally{[IO.File]::WriteAllText($l,$t,[Text.Encoding]::UTF8);Remove-Item -LiteralPath $p,$o,$e -Force -ErrorAction SilentlyContinue};if($c -eq 0){New-Item -ItemType File -Force -Path ($m+'.ok') | Out-Null}else{New-Item -ItemType File -Force -Path ($m+'.failed') | Out-Null}";
    var encoded=btoa(unescape(encodeURIComponent(script)).split('').map(function(c){return c+'\0';}).join(''));
    try{meshserver.send({action:'runcommands',nodeids:[self.node],type:1,runAsUser:0,cmds:'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+encoded});}catch(e){self.fail(e.message);return;}
    var redirect,ended=false,start=Date.now(),interval,timer;
    function finish(msg){if(ended)return;ended=true;clearInterval(interval);clearTimeout(timer);try{redirect.Stop();}catch(e){}self.busy=false;self.status(msg);}
    function query(){if(Date.now()-start>600000){finish('Результат неизвестен: время ожидания истекло. Проверьте терминал и журналы на компьютере.');return;}try{redirect.sendText(JSON.stringify({action:'ls',reqid:2,path:dir}));}catch(e){finish('Результат неизвестен: файловое соединение прервано.');}}
    var protocol=CreateRemoteFiles(function(data){var m=data;try{if(typeof m==='string')m=JSON.parse(m);}catch(e){return;}if(!m||Number(m.reqid)!==2||!Array.isArray(m.dir))return;var ok='restic-'+id+'.ok',bad='restic-'+id+'.failed';var hit=m.dir.find(function(x){return x.n===ok||x.n===bad;});if(hit){try{redirect.sendText(JSON.stringify({action:'rm',reqid:3,path:dir,delfiles:[hit.n],rec:false}));}catch(e){}finish(hit.n===ok?'Установка завершена успешно. Проверьте первый бекап.':'Установка завершилась с ошибкой. Откройте журнал.');if(hit.n===bad){var panel=document.getElementById('restic-log-panel');if(panel)panel.hidden=false;self.readInstallLog(self.node);}}});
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
