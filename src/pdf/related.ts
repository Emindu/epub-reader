// Local latent semantic indexing over page/term TF-IDF vectors. Power iteration
// on the sparse matrix avoids a dense page-by-page similarity matrix.
const ignored=new Set('the a an is to that and or do are of this with these those there from have been we by for not in on was has it as its'.split(' '));
const terms=(text:string)=>text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.filter(t=>!ignored.has(t))||[];
function normalize(v:Float64Array) {
  let norm=0;
  for(const n of v) norm+=n*n;
  if (norm<1e-12) return false;
  const scale=1/Math.sqrt(norm);
  for(let i=0;i<v.length;i++)v[i]*=scale;
  return true;
}
function dot(a:Float64Array,b:Float64Array) {
  let result=0;
  for(let i=0;i<a.length;i++) result+=a[i]*b[i];
  return result;
}
export type Kernel={
  memory:WebAssembly.Memory;
  __heap_base:WebAssembly.Global;
  step:(offsets:number,columns:number,weights:number,axis:number,work:number,n:number,m:number)=>void;
};

// Pack once per batch. The same compressed sparse rows are used by both engines.
// The worker processes one request at a time and reuses its linear memory.
function iteration(rows:Map<number,number>[],terms:number,kernel?:Kernel) {
  const n=rows.length;
  const count=rows.reduce((sum,row)=>sum+row.size,0);
  const start=kernel?Number(kernel.__heap_base.value):0;
  const column=start+4*(n+1);
  const weight=Math.ceil((column+4*count)/8)*8;
  const vector=weight+8*count;
  const scratch=vector+8*n;
  const end=scratch+8*terms;
  if(kernel && end>kernel.memory.buffer.byteLength){
    kernel.memory.grow(Math.ceil((end-kernel.memory.buffer.byteLength)/65536));
  }
  const buffer=kernel?.memory.buffer??new ArrayBuffer(end);
  const offsets=new Uint32Array(buffer,start,n+1);
  const columns=new Uint32Array(buffer,column,count);
  const weights=new Float64Array(buffer,weight,count);
  const values=new Float64Array(buffer,vector,n);
  const work=new Float64Array(buffer,scratch,terms);
  let index=0;
  rows.forEach((row,j)=>{
    row.forEach((value,i)=>{columns[index]=i;weights[index++]=value;});
    offsets[j+1]=index;
  });
  if(kernel)return (axis:Float64Array)=>{
    values.set(axis);
    kernel.step(start,column,weight,vector,scratch,n,terms);
    axis.set(values);
  };
  return (axis:Float64Array)=>{
    work.fill(0);
    for(let j=0;j<n;j++){
      for(let i=offsets[j];i<offsets[j+1];i++)work[columns[i]]+=weights[i]*axis[j];
    }
    for(let j=0;j<n;j++){
      let sum=0;
      for(let i=offsets[j];i<offsets[j+1];i++)sum+=weights[i]*work[columns[i]];
      axis[j]=sum;
    }
  };
}

export function related(texts:string[],query:string,kernel?:Kernel) {
  const ids=new Map<string,number>(),counts:number[]=[];
  const rows=texts.map(text=>{
    const row=new Map<number,number>();
    for(const term of terms(text)) {
      if (!ids.has(term)) {ids.set(term,counts.length);counts.push(0);}
      const i=ids.get(term)!;
      if (!row.has(i)) counts[i]++;
      row.set(i,(row.get(i)||0)+1);
    }
    return row;
  });
  const weight=(id:number)=>Math.log((rows.length+1)/(counts[id]+1))+1;
  for (const row of rows) {
    let norm=0;
    row.forEach((n,i)=>{const value=(1+Math.log(n))*weight(i);row.set(i,value);norm+=value*value;});
    row.forEach((v,i)=>row.set(i,v/Math.sqrt(norm)));
  }
  const q=new Float64Array(ids.size);
  for(const term of terms(query)) {
    const i=ids.get(term);
    if (i!==undefined) q[i]+=weight(i);
  }
  if (!normalize(q)) return texts.map(()=>0);
  function project(v:Float64Array) {
    return Float64Array.from(rows,row=>{
      let score=0;row.forEach((value,i)=>score+=v[i]*value);return score;
    });
  }
  const exact=project(q),score=exact.slice(),basis:Float64Array[]=[];
  const advance=iteration(rows,ids.size,kernel);
  const k=Math.min(12,Math.ceil(Math.sqrt(rows.length)));
  for(let n=0;n<k;n++) {
    const axis=Float64Array.from(rows,(_,i)=>Math.sin((i+1)*(n+1)*1.41));
    for(let step=0;step<5;step++) {
      advance(axis);
      for(const prev of basis) {
        const c=dot(axis,prev);
        for(let i=0;i<axis.length;i++) axis[i]-=c*prev[i];
      }
      if (!normalize(axis)) break;
    }
    if (!normalize(axis)) break;
    basis.push(axis);
    const strength=dot(axis,exact);
    for(let i=0;i<axis.length;i++) score[i]+=axis[i]*strength;
  }
  return Array.from(score);
}
