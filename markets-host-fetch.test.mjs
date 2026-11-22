import test from 'node:test';
import assert from 'node:assert/strict';
import {marketRead} from './markets.mjs';
test('default transport preserves the host fetch receiver, like the real edge runtime',async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=function(url,options){assert.equal(this,globalThis);assert.equal(options.redirect,'manual');return Promise.resolve(Response.json({jsonrpc:'2.0',id:1,result:{structuredContent:{launches:[]}}}));};
 try{assert.equal((await marketRead({network:'base',view:'launches'})).network,'base');}
 finally{globalThis.fetch=original;}
});
