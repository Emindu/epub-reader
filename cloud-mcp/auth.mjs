import {createHash,randomBytes} from 'node:crypto';
const random=()=>randomBytes(32).toString('base64url');
export const digest=value=>createHash('sha256').update(value).digest('hex');
const pkce=value=>createHash('sha256').update(value).digest('base64url');
const scope='read:library';
const validToken=x=>typeof x==='string'&&/^[\w-]{43}$/.test(x);

// Public PKCE clients. Registration never permits an arbitrary callback host.
function client(uri){
  if(uri==='https://claude.ai/api/mcp/auth_callback')return 'read-claude';
  if(uri==='https://chatgpt.com/connector_platform_oauth_redirect'||
     typeof uri==='string'&&/^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/.test(uri))return 'read-chatgpt';
}
export function installAuth(app,{issuer,apiKey,allowed,verify,grants}){
  const resource=issuer+'/mcp';
  const metadata=issuer+'/.well-known/oauth-protected-resource/mcp';
  const acceptable=r=>r===undefined||r===resource;
  const invalid=(res,error='invalid_request')=>res.status(400).json({error});
  app.get(['/.well-known/oauth-protected-resource/mcp','/.well-known/oauth-protected-resource'],(_,res)=>
    res.json({resource,authorization_servers:[issuer],scopes_supported:[scope],bearer_methods_supported:['header']}));
  app.get('/.well-known/oauth-authorization-server',(_,res)=>res.json({
    issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',
    registration_endpoint:issuer+'/register',revocation_endpoint:issuer+'/revoke',
    response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
    scopes_supported:[scope],token_endpoint_auth_methods_supported:['none'],
    code_challenge_methods_supported:['S256'],authorization_response_iss_parameter_supported:true
  }));
  app.post('/register',(req,res)=>{
    const uris=req.body?.redirect_uris;
    if(!Array.isArray(uris)||!uris.length||!client(uris[0])||uris.some(u=>client(u)!==client(uris[0])))
      return invalid(res,'invalid_redirect_uri');
    return res.status(201).json({client_id:client(uris[0]),redirect_uris:uris,
      token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});
  });
  function valid(q){
    return q&&q.response_type==='code'&&q.client_id&&q.client_id===client(q.redirect_uri)&&
      q.code_challenge_method==='S256'&&validToken(q.code_challenge)&&acceptable(q.resource)&&
      (!q.scope||q.scope===scope)&&typeof q.state==='string'&&q.state.length>0&&q.state.length<2048;
  }
  for(const method of ['get','post'])app[method]('/authorize',(req,res)=>{
    const q=method==='get'?req.query:req.body;
    if(!valid(q))return invalid(res);
    const nonce=random();
    res.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; connect-src 'self' https://identitytoolkit.googleapis.com");
    const safe=JSON.stringify({q,apiKey,issuer}).replaceAll('<','\\u003c');
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Read Connect</title>
<style nonce="${nonce}">body{margin:9vh auto;padding:0 24px;max-width:440px;color:#213731;background:#faf9f5;font:17px/1.5 system-ui}h1{font:36px Georgia}input,button{display:block;box-sizing:border-box;width:100%;font:inherit;padding:11px;margin:6px 0 16px;border:1px solid #839891;border-radius:8px}button{background:#164639;color:white;cursor:pointer}label{font-weight:600}small{display:block}#error{color:#973527}</style>
<main><strong>Read Connect</strong><h1>Connect to ${q.client_id==='read-claude'?'Claude':'ChatGPT'}?</h1>
<p>Allow read-only access to your synced library, reading progress, daily journals, recorded passages, reflections, annotations, drawings, collections, linked notes, connections between synced passages and approved cloud review cards. Live details, passages and selected text are only available when separately enabled in an open reader. Sharing a PDF figure requires a one-time token. Enabling semantic indexing in Read lets connected clients search excerpts from synced books, including unread sections. If you separately enable the inbox, connected clients may submit drafts for your review.</p>
<small>This grants access for up to 30 days. Only continue if you started this connection. Your password goes directly to Firebase.</small>
<form><label>Email<input id="email" type="email" autocomplete="username" required></label>
<label>Read password<input id="password" type="password" autocomplete="current-password" required></label>
<button>Sign in and allow access</button><button type="button" id="cancel">Cancel</button></form><p role="alert" id="error"></p></main>
<script nonce="${nonce}">
const {q,apiKey,issuer}=${safe};
document.querySelector('#cancel').onclick=()=>{
 const dest=new URL(q.redirect_uri);dest.search=new URLSearchParams({error:'access_denied',state:q.state,iss:issuer});location.replace(dest);
};
document.querySelector('form').onsubmit=async e=>{
 e.preventDefault();const btn=e.target.querySelector('button');btn.disabled=true;
 try{
  const response=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+encodeURIComponent(apiKey),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:document.querySelector('#email').value.trim(),password:document.querySelector('#password').value,returnSecureToken:true})});
  document.querySelector('#password').value='';
  if(!response.ok)throw Error();
  const {idToken}=await response.json();
  const consent=await fetch('/consent',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+idToken},body:JSON.stringify(q)});
  if(!consent.ok)throw Error();
  location.replace((await consent.json()).redirect);
 }catch{document.querySelector('#error').textContent='Could not authorize. Check your Read account and try again.';btn.disabled=false;}
};
</script></html>`);
  });
  const issue=async(type,data,expires)=>{
    const token=random();
    await grants.put(type+'/'+digest(token),{...data,expires,resource});
    return token;
  };
  async function lookup(type,token){
    if(!validToken(token))return;
    const record=await grants.get(type+'/'+digest(token));
    if(record&&record.expires>Date.now()&&record.resource===resource&&allowed.has(record.uid))return record;
  }
  app.post('/consent',async(req,res)=>{
    const q=req.body;
    if(req.get('origin')!==issuer||!req.is('application/json')||!valid(q))return invalid(res);
    const claims=await verify((req.get('authorization')||'').replace(/^Bearer /,'')).catch(()=>null);
    if(!claims||!allowed.has(claims.uid)||!(claims.auth_time*1000>Date.now()-300000))return res.sendStatus(403);
    const code=await issue('code',{uid:claims.uid,client:q.client_id,challenge:q.code_challenge,uri:q.redirect_uri},Date.now()+120000);
    const url=new URL(q.redirect_uri);
    url.search=new URLSearchParams({code,state:q.state,iss:issuer});
    res.json({redirect:url.href});
  });
  app.post('/token',async(req,res)=>{
    const b=req.body||{};
    const refresh=b.grant_type==='refresh_token';
    if(!refresh&&b.grant_type!=='authorization_code')return invalid(res,'unsupported_grant_type');
    const type=refresh?'refresh':'code';
    const token=refresh?b.refresh_token:b.code;
    const grant=await lookup(type,token);
    if(!grant||grant.client!==b.client_id||!acceptable(b.resource)||(b.scope&&b.scope!==scope))
      return invalid(res,'invalid_grant');
    if(!refresh&&(b.redirect_uri!==grant.uri||typeof b.code_verifier!=='string'||
       !/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier)||pkce(b.code_verifier)!==grant.challenge))
      return invalid(res,'invalid_grant');
    if(!await grants.remove(type+'/'+digest(token)))return invalid(res,'invalid_grant');
    const expires=refresh?grant.expires:Date.now()+30*86400000;
    const data={uid:grant.uid,client:grant.client};
    const ttl=Math.min(3600,Math.floor((expires-Date.now())/1000));
    const access_token=await issue('access',data,Date.now()+ttl*1000);
    const refresh_token=await issue('refresh',data,expires);
    res.json({access_token,refresh_token,token_type:'Bearer',expires_in:ttl,scope});
  });
  app.post('/revoke',async(req,res)=>{
    const token=req.body?.token;
    if(validToken(token))await Promise.all(['access','refresh'].map(t=>grants.remove(t+'/'+digest(token))));
    res.sendStatus(200);
  });
  return async(req,res,next)=>{
    const grant=await lookup('access',/^Bearer ([\w-]+)$/i.exec(req.get('authorization')||'')?.[1]);
    if(!grant)return res.set('WWW-Authenticate','Bearer resource_metadata="'+metadata+'", scope="'+scope+'"').status(401).json({error:'unauthorized'});
    req.uid=grant.uid;
    req.clientId=grant.client;
    next();
  };
}
