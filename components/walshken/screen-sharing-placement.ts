// Viewport coordinates, independent of document flow. Reserve a small buffer
// around controls; choose the largest clear rectangle closest to bottom-right.
export type SharingRect={left:number;top:number;right:number;bottom:number};
type Placement={left:number;top:number;width:number;height:number};
export function findSharingPanelPlacement(bounds:SharingRect,desiredHeight:number,obstacles:SharingRect[]):Placement|null{
 const availableWidth=bounds.right-bounds.left;
 if(availableWidth<110||bounds.bottom<=bounds.top)return null;
 const gap=5;
 const blockers=obstacles.filter(r=>r.right>bounds.left&&r.left<bounds.right&&r.bottom>bounds.top&&r.top<bounds.bottom)
   .map(r=>({left:r.left-gap,right:r.right+gap,top:r.top-gap,bottom:r.bottom+gap}));
 let best:Placement|null=null,bestScore=-Infinity;
 for(const width of new Set([350,280,220,160].map(value=>Math.min(value,availableWidth)))){
  const clamp=(x:number)=>Math.max(bounds.left,Math.min(bounds.right-width,x));
  const columns=new Set([bounds.right-width,bounds.left,...blockers.flatMap(r=>[clamp(r.left-width),clamp(r.right)])]);
  for(const left of columns){
   const intervals=blockers.filter(r=>r.left<left+width&&r.right>left)
    .map(r=>[Math.max(bounds.top,r.top),Math.min(bounds.bottom,r.bottom)])
    .filter(([top,bottom])=>bottom>top).sort((a,b)=>a[0]-b[0]);
   let cursor=bounds.top;
   function consider(end:number){
    const height=Math.min(desiredHeight,end-cursor);
    if(height<42)return;
    const top=end-height;
    const score=height*10000+width*20+end+left*.01;
    if(score>bestScore){bestScore=score;best={left,top,width,height};}
   }
   for(const [top,bottom] of intervals){if(top>cursor)consider(top);cursor=Math.max(cursor,bottom);}
   if(cursor<bounds.bottom)consider(bounds.bottom);
  }
 }
 return best;
}
