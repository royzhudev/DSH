import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {postAction} from "../../src/server/post.js";
const code=readFileSync("web/js/app.js","utf8");
const {postActors,postImage20}=new Function(code.slice(code.indexOf("function postActors("),code.indexOf("function postCastCards("))+"return {postActors,postImage20}")();

test("分镜按角色 ID 和对白关联，旧片不猜测同名角色",()=>{
  const job={id:"j",cast:[{name:"小满",id:"1",description:"短发"},{name:"小满",id:"2"},{name:"店主",id:"3"}]};
  const s={cast:[{name:"小满",id:"1"}],lines:[{speaker:"小满"},{speaker:"店主"}]};
  const actors=postActors(job,s,{});
  assert.deepEqual(actors.map((c:any)=>c.id),["1","3"]);
  assert.equal(actors[0].description,"短发");
  assert.equal(postActors(job,{},{cast:["小满"]})[0].id,undefined);
  assert.equal(postImage20(job,1,actors[0]),"/api/cast/1/image");
  assert.equal(postImage20({...job,portraits:["1"]},1,actors[0]),"/api/videos/j/post/1/portrait/1");
});
test("工程版本只接受候选 ID，字幕与配音有独立约束",()=>{
  assert.equal(postAction.safeParse({action:"apply",file:"a.mp4"}).success,false);
  assert.equal(postAction.safeParse({action:"dub",lines:[{text:"台词",voice:"v",rate:4}],burn:true}).success,false);
  assert.equal(postAction.safeParse({action:"captions",burn:false,cues:[]}).success,true);
});
