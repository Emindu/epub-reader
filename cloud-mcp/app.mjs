import {usageRoutes} from './usage.mjs';
import {checkEncoder} from './encoder.mjs';
import {semanticRoutes} from './semantic.mjs';
import {passages} from './knowledge.mjs';
import {knowledgeRoutes,due} from './reviews.mjs';
import {inbox} from './inbox.mjs';
import {liveBridge} from './live.mjs';
import express from 'express';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {installAuth} from './auth.mjs';
import {tools} from './tools.mjs';

export function createApp(config){
  const app=express();
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});
    next();
  });
  app.get('/health',(_,res)=>res.json({ok:true}));
  let ready;
  app.get('/health/semantic',async(_,res)=>{
    if(!config.db.semantic)return res.sendStatus(503);
    ready??=Promise.all([checkEncoder(),config.db.semantic.probe(),import('./extract.mjs')])
      .then(()=>true).catch(()=>false);
    const ok=await ready;
    res.status(ok?200:503).json({ok});
  });
  const live=liveBridge(app,config);
  const send=inbox(app,config.grants,config.db);
  usageRoutes(app,config);
  knowledgeRoutes(app,config);
  semanticRoutes(app,config,passages);
  app.use(express.json({limit:'128kb'}),express.urlencoded({extended:false,limit:'16kb'}));
  const auth=installAuth(app,config);
  app.all('/mcp',(req,res,next)=>{
    if(req.get('origin')&&![config.issuer,'https://chatgpt.com','https://claude.ai'].includes(req.get('origin')))return res.sendStatus(403);
    next();
  },auth,async(req,res)=>{
    if(req.method!=='POST')return res.set('Allow','POST').sendStatus(405);
    const server=tools(config.db,req.uid,(args,signal)=>live(req.uid,req.clientId,args,signal),
      (kind,data)=>send(req.uid,req.clientId,kind,data),args=>due(config.reviews,req.uid,args));
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.once('close',()=>{void server.close().catch(()=>{});});
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  });
  app.use((err,_req,res,_next)=>{
    if(res.headersSent)return res.end();
    res.status(err.status===400||err.status===413?err.status:500).json({error:'request_failed'});
  });
  return app;
}
