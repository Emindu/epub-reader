export type Place={id:string;page:number};
export type Link={id:string;a:Place;b:Place;text:string};
export type Collection={id:string;name:string;ids:string[];links:Link[]};
export const researchKey='read.pdf.research.v1';
export const newCollection=(id:string,name='My research'):Collection=>({id:crypto.randomUUID(),name,ids:[id],links:[]});

// Older collections and their page links used array positions as identities.
// Persist IDs before publishing a snapshot so reordering cannot rename records.
export function collections():Collection[]{
  const groups:Collection[]=JSON.parse(localStorage.getItem(researchKey)||'[]');
  if(!Array.isArray(groups))throw Error('Cannot read PDF collections');
  let changed=false;
  for(const g of groups){
    if(!g.id){g.id=crypto.randomUUID();changed=true;}
    for(const link of g.links)if(!link.id){link.id=crypto.randomUUID();changed=true;}
  }
  if(changed)localStorage.setItem(researchKey,JSON.stringify(groups));
  return groups;
}
