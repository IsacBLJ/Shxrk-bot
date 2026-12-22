import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readOpenGiveaway, recoverPost} from './giveaway-recovery.js';

const post = () => ({ id:'123', author:{id:'bot'}, guildId:'guild', channelId:'456',createdTimestamp:Date.now(),
  components:[{components:[{customId:'giveaway:join:123'}]}],
  embeds:[{title:'10M (5M Each)',description:'Good luck!\n\n**Duration:** <t:'+Math.floor(Date.now()/1000+3600)+':R>\n**Host:** <@789>\n**Mode:** Standard',
    fields:[{name:'Entries',value:'4'},{name:'Winner Slots',value:'2'},{name:'Claimtime',value:'12 Hours'}]}]});
test('recover exact details without guessing missing entrants or overwriting decisions',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE giveaways(message_id TEXT PRIMARY KEY,guild_id,channel_id,host_id,prize,each_prize,description,ends_at,mode,winner_slots,claim_time,created_at,missing_entries,status DEFAULT 'active'); CREATE TABLE giveaway_entries(message_id); INSERT INTO giveaway_entries VALUES ('123')");
  const msg=post();
  const g=recoverPost(db,msg,'bot');
  assert.equal(g.prize,'10M'); assert.equal(g.each_prize,'5M'); assert.equal(g.description,'Good luck!');
  assert.equal(g.winner_slots,2); assert.equal(g.claim_time,'12 Hours'); assert.equal(g.missing_entries,3);
  assert.equal(g.host_id,'789');
  db.exec("UPDATE giveaways SET status='ended'");
  assert.equal(recoverPost(db,msg,'bot'),null);
  assert.equal(db.prepare('SELECT status FROM giveaways').get().status,'ended');
  db.close();
});
test('ignore expired, foreign or mismatched panels',()=>{
  assert.equal(readOpenGiveaway(post(),'bot',Date.now()+7200000),null);
  assert.equal(readOpenGiveaway(post(),'other'),null);
  assert.equal(readOpenGiveaway({...post(),id:'5'},'bot'),null);
});
