import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=readFileSync("web/js/app.js","utf8");
const location={hash:""};
const {parseRoute,creationUrl,ideaFormat}=new Function("location",
  source.slice(source.indexOf("function creationTypes("),source.indexOf("function startWriting("))+
  source.slice(source.indexOf("function parseRoute("),source.indexOf("async function render()"))+
  ";return {parseRoute,creationUrl,ideaFormat}"
)(location);

test("首页、模板和旧创作地址互不冲突",()=>{
  assert.equal(parseRoute().name,"home");
  location.hash="#/templates";
  assert.equal(parseRoute().name,"templates");
  location.hash="#/create";
  assert.equal(parseRoute().format,-1);
  location.hash="#/jobs/abc";
  assert.deepEqual(parseRoute(),{name:"job",id:"abc"});
});

test("七类创意的关键词匹配和工作台路由",()=>{
  ["都市短剧","折叠杯广告","摄影教程","旅行随拍","视频复刻","动作迁移","数字人口播广告"].forEach((text,i)=>{
    assert.equal(ideaFormat(text),i);
    location.hash=creationUrl(i);
    assert.deepEqual(parseRoute(),{name:"create",format:i});
  });
});
