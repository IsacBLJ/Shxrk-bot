import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initTags, handleTags, allowed, scan, denial } from './spawner-tags.js';

function controls(data) {
  assert.equal(data.flags, 32768);
  assert.equal(data.components[0].type, 17);
  return data.components[0].components.flatMap(r=>r.type===9 ? [r.accessory] : r.type===1 ? r.components : [])
    .sort((a,b)=>b.type-a.type);
}
const user = (source, enabled = true) => ({ id: '42', primary_guild: {
  identity_guild_id: source, identity_enabled: enabled, tag: 'ABC',
} });
test('scan paginates, separates identical text and ignores bots and hidden tags', async () => {
  const members = Array.from({length:1000}, (_,i) => ({user:{...user('1'),id:String(i+1)}}));
  const result = await scan({id:'g',client:{rest:{get:async (_, {query}) =>
    query.get('after') === '0' ? members : [{user:user('2')},{user:user('3',false)},{user:{...user('4'),bot:true}}]}}});
  assert.equal(result.size,2);
  assert.equal(result.get('1').count,1000);
  assert.equal(result.get('2').count,1);
});
test('private manager panel adds and removes guild-specific rules and checks current wearer', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initTags(db);
  let profile = user('1'), panel, replies = 0;
  const guild = {id:'g',client:{rest:{get:async path => path.includes('members') ? [{user:profile}] : profile}}};
  const i = {id:'session',guildId:'g',guild,user:{id:'manager'},commandName:'spawner',
    isChatInputCommand:()=>true,options:{getSubcommand:()=> 'automod'},
    deferReply:async data=>assert.equal(data.flags,64),deferUpdate:async()=>{},
    reply:async()=>replies++,editReply:async data=>{ panel=data; }};
  const run = (event,manager=true)=>handleTags(event,db,()=>manager,async()=>{});
  await run(i,false);
  assert.equal(replies,1);
  await run(i);
  const select = {...i,isChatInputCommand:()=>false,customId:controls(panel).find(c=>c.label==='Blacklist').custom_id};
  await run({...select,user:{id:'other'}});
  assert.equal(replies,2);
  assert.equal(await allowed(db,guild,'42'),true);
  await run(select);
  assert.equal(await allowed(db,guild,'42'),false);
  assert.equal(await allowed(db,{...guild,id:'other'},'42'),true);
  for (profile of [user('1',false),user('2'),{id:'42'}]) assert.equal(await allowed(db,guild,'42'),true);
  profile = user('1');
  await run({...select,customId:'tagmod:session:remove:0:unblock:1'});
  assert.equal(await allowed(db,guild,'42'),true);
  assert.equal(denial,'Ur not allowed to make this ticket! Try find out why it says this on your own');
});

test('39 tags render unique control IDs on seven pages and the blocked list', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initTags(db);
  const members = Array.from({length:39}, (_,k) => ({user:user(String(k+1))}));
  let view;
  const event = {id:'pages',guildId:'g',guild:{id:'g',client:{rest:{get:async()=>members}}},
    user:{id:'manager'},commandName:'spawner',isChatInputCommand:()=>true,
    options:{getSubcommand:()=> 'automod'},deferReply:async()=>{},deferUpdate:async()=>{},
    editReply:async data=>{
      view=controls(data);
      assert.equal(new Set(view.map(c=>c.custom_id)).size,view.length);
    }};
  const run = e=>handleTags(e,db,()=>true,async()=>{},async()=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="red"/></svg>'));
  const click = (c,values)=>run({...event,isChatInputCommand:()=>false,customId:c.custom_id,values});
  await run(event);
  const ids = new Set();
  for (let page=1; page<=7; page++) {
    const buttons = view.filter(c=>c.label==='Blacklist');
    assert.equal(buttons.length,page===7 ? 3 : 6);
    for (const button of buttons) ids.add(button.custom_id.split(':').at(-1));
    const next = view.find(c=>c.label==='Next');
    assert.equal(next.disabled,page===7);
    if (!next.disabled) await click(next);
  }
  assert.equal(ids.size,39);
  const target = view.find(c=>c.label==='Blacklist');
  await click(target);
  assert.equal(view.filter(c=>c.label==='Blacklist').length,2);
  await click(view.find(c=>c.label==='Blocked'));
  const remove = view.find(c=>c.label==='Unblock');
  assert.equal(remove.style,3);
  assert.equal(remove.custom_id.split(':').at(-1),target.custom_id.split(':').at(-1));
  await click(remove);
  assert.ok(view.every(c=>c.type===2));
});

test('search filters all pages and blocked tags without rescanning', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initTags(db);
  let panel, modal, payload, scans = 0;
  const members = Array.from({length:30}, (_,k) => ({user:user(String(k+1))}));
  members[29].user.primary_guild.tag = 'XS';
  members[29].user.primary_guild.badge = 'abc';
  const emojis = new Map();
  let uploads = 0;
  const client = {application:{emojis:{fetch:async()=>emojis,create:async({name})=>{
    uploads++;
    const emoji = {name,id:'123'};
    emojis.set(emoji.id,emoji);
    return emoji;
  }}}};
  const base = {client,id:'search',guildId:'g',guild:{id:'g',client:{rest:{get:async()=>{ scans++; return members; }}}},
    user:{id:'manager'},commandName:'spawner',isChatInputCommand:()=>true,
    options:{getSubcommand:()=> 'automod'},deferReply:async()=>{},deferUpdate:async()=>{},
    showModal:async m=>{modal=m;}, editReply:async data=>{payload=data;panel=controls(data);}};
  const run = e=>handleTags(e,db,()=>true,async()=>{},async()=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="red"/></svg>'));
  const click = (label,values)=>run({...base,isChatInputCommand:()=>false,customId:panel.find(c=>c.label===label).custom_id,values});
  const search = async q=>{
    await click('Search');
    await run({...base,isChatInputCommand:()=>false,customId:modal.custom_id,fields:{getTextInputValue:()=>q}});
  };
  await run(base);
  await search(' s ');
  const badge = () => panel.find(c=>c.type===3)?.options[0].emoji?.id;
  assert.equal(badge(),'123');
  assert.equal(panel[0].options[0].value,'30');
  await click(undefined,['30']);
  assert.ok(panel.every(c=>c.type===2));
  await click('Blocked');
  assert.ok(JSON.stringify(payload).includes(':123>'));
  assert.equal(uploads,1);
  await search('zzz');
  assert.ok(panel.every(c=>c.type===2));
  await click('Clear search');
  assert.equal(panel.filter(c=>c.label==='Unblock').length,1);
  await click('Available');
  await search('a');
  assert.equal(badge(),undefined);
  assert.equal(panel[0].options.length,10);
  assert.equal(scans,1);
});

test('Blocked clears previous search, pages unworn tags and unblocks only the chosen server', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  initTags(db);
  for (let k=1;k<=7;k++) db.prepare('INSERT INTO spawner_tag_rules VALUES (?,?,?)').run('g',String(k),'TAG'+k);
  let view, modal;
  const base={id:'allrules',guildId:'g',guild:{id:'g',client:{rest:{get:async()=>[]}}},
    user:{id:'manager'},isChatInputCommand:()=>true,commandName:'spawner',options:{getSubcommand:()=> 'automod'},
    deferReply:async()=>{},deferUpdate:async()=>{},showModal:async m=>{modal=m;},editReply:async p=>{view=controls(p);}};
  const run=e=>handleTags(e,db,()=>true,async()=>{});
  const click=label=>run({...base,isChatInputCommand:()=>false,customId:view.find(c=>c.label===label).custom_id});
  const buttons=()=>view.filter(c=>c.label==='Unblock');
  await run(base);
  await click('Search');
  await run({...base,isChatInputCommand:()=>false,customId:modal.custom_id,fields:{getTextInputValue:()=> 'zzz'}});
  await click('Blocked');
  assert.equal(buttons().length,6);
  await click('Next');
  assert.equal(buttons().length,1);
  await click('Unblock');
  assert.equal(buttons().length,6);
  assert.deepEqual(db.prepare('SELECT source FROM spawner_tag_rules ORDER BY source').all().map(r=>r.source),['1','2','3','4','5','6']);
});
