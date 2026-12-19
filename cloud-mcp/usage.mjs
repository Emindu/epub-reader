// Project usage only. Billing-account totals and invoices are never exposed.
const metrics={
  requests:'run.googleapis.com/request_count',
  cpu:'run.googleapis.com/container/cpu/allocation_time',
  memory:'run.googleapis.com/container/memory/allocation_time',
  reads:'firestore.googleapis.com/document/read_count',
  writes:'firestore.googleapis.com/document/write_count'
};
const services=['read-sync','read-connect','read-web'];

// Firestore's daily quotas reset around midnight Pacific time.
function midnight(date,month){
  const local=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'numeric',day:'numeric',hourCycle:'h23',hour:'numeric'});
  const parts=d=>Object.fromEntries(local.formatToParts(d).map(p=>[p.type,Number(p.value)]));
  const p=parts(date);
  const morning=new Date(Date.UTC(p.year,p.month-1,month?1:p.day,8));
  return new Date(+morning-parts(morning).hour*3600000);
}
export async function measure(project,token,now=new Date(),request=fetch){
  const month=midnight(now,true),day=midnight(now,false);
  async function metric([key,type]){
    const run=type.startsWith('run.');
    const totals=run?Object.fromEntries(services.map(s=>[s,0])):{all:0};
    const params=new URLSearchParams({
      filter:'metric.type="'+type+'"',
      'interval.startTime':(run?month:day).toISOString(),'interval.endTime':now.toISOString(),
      'aggregation.alignmentPeriod':'86400s','aggregation.perSeriesAligner':'ALIGN_SUM',pageSize:'100000'
    });
    const signal=AbortSignal.timeout(12000);
    for(;;){
      const r=await request('https://monitoring.googleapis.com/v3/projects/'+project+'/timeSeries?'+params,
        {headers:{Authorization:'Bearer '+token},signal});
      if(!r.ok)throw Error('Metrics unavailable');
      const data=await r.json();
      if(data.executionErrors?.length)throw Error('Incomplete usage');
      for(const series of data.timeSeries||[]){
        const name=run?series.resource.labels.service_name:'all';
        if(!Object.hasOwn(totals,name))continue;
        for(const {value} of series.points)totals[name]+=Number(value.int64Value??value.doubleValue);
      }
      if(!data.nextPageToken)break;
      params.set('pageToken',data.nextPageToken);
    }
    return [key,totals];
  }
  const result=await Promise.all(Object.entries(metrics).map(metric));
  return {asOf:+now,day:+day,month:+month,metrics:Object.fromEntries(result)};
}

export function usageRoutes(app,{allowed,usage}){
  let cache,until=0;
  app.post('/live/usage',async(req,res)=>{
    // Only for the private single-account deployment. Fail closed if expanded.
    if(!usage||allowed.size!==1||!allowed.has(req.uid))return res.sendStatus(403);
    if(!cache||Date.now()>=until){
      until=Date.now()+900000;
      cache=usage().catch(()=>{cache=undefined;});
    }
    const report=await cache;
    if(!report)return res.sendStatus(503);
    res.json(report);
  });
}
