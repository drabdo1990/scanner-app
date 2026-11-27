// Image processing written from scratch: edge detection, perspective warp, filters.
const clamp=(v,a=0,b=255)=>v<a?a:v>b?b:v;

export function makeCanvas(w,h){const c=document.createElement('canvas');c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));return c}

export async function loadBitmap(blob){
  if(self.createImageBitmap){
    try{return await createImageBitmap(blob,{imageOrientation:'from-image'})}catch(e){try{return await createImageBitmap(blob)}catch(_){}}
  }
  return new Promise((res,rej)=>{const u=URL.createObjectURL(blob);const i=new Image();i.onload=()=>{res(i)};i.onerror=rej;i.src=u});
}
export const bmpSize=b=>({w:b.width||b.naturalWidth,h:b.height||b.naturalHeight});

export function toBlob(canvas,type='image/jpeg',q=0.88){return new Promise(r=>canvas.toBlob(r,type,q))}

// Downscale any bitmap/canvas so that its longest side is <= max
export function fitCanvas(src,max){
  const {w,h}=src instanceof HTMLCanvasElement?{w:src.width,h:src.height}:bmpSize(src);
  const s=Math.min(1,max/Math.max(w,h));
  const c=makeCanvas(w*s,h*s);const x=c.getContext('2d');x.imageSmoothingQuality='high';x.drawImage(src,0,0,c.width,c.height);return c;
}

// ---------- document edge detection ----------
// Returns normalized corners [tl,tr,br,bl] or null.
export function detectDocument(src){
  const {w:W,h:H}=src instanceof HTMLCanvasElement?{w:src.width,h:src.height}:bmpSize(src);
  const s=Math.min(1,240/Math.max(W,H));
  const w=Math.max(8,Math.round(W*s)),h=Math.max(8,Math.round(H*s));
  const c=makeCanvas(w,h);const cx=c.getContext('2d',{willReadFrequently:true});cx.drawImage(src,0,0,w,h);
  const d=cx.getImageData(0,0,w,h).data;
  let g=new Float32Array(w*h);
  for(let i=0;i<w*h;i++)g[i]=0.299*d[i*4]+0.587*d[i*4+1]+0.114*d[i*4+2];
  g=boxBlur(g,w,h,2);
  // Otsu threshold
  const hist=new Float64Array(256);for(let i=0;i<g.length;i++)hist[clamp(Math.round(g[i]))]++;
  let tot=g.length,sum=0;for(let i=0;i<256;i++)sum+=i*hist[i];
  let sB=0,wB=0,best=-1,thr=128;
  for(let t=0;t<256;t++){wB+=hist[t];if(!wB)continue;const wF=tot-wB;if(!wF)break;sB+=t*hist[t];const mB=sB/wB,mF=(sum-sB)/wF;const v=wB*wF*(mB-mF)*(mB-mF);if(v>best){best=v;thr=t}}
  let bestQuad=null,bestScore=0;
  for(const pol of [true,false]){
    const mask=new Uint8Array(w*h);
    for(let i=0;i<w*h;i++)mask[i]=(pol?g[i]>thr:g[i]<=thr)?1:0;
    const lab=new Int32Array(w*h);let n=0;const stack=new Int32Array(w*h);
    for(let i=0;i<w*h;i++){
      if(!mask[i]||lab[i])continue;
      n++;let sp=0;stack[sp++]=i;lab[i]=n;
      let area=0,sides=0,tl=1e9,br=-1e9,tr=-1e9,bl=1e9,pTL,pBR,pTR,pBL,tb=false,bb=false,lb=false,rb=false;
      while(sp){
        const p=stack[--sp];const x=p%w,y=(p/w)|0;area++;
        if(x===0)lb=true;if(x===w-1)rb=true;if(y===0)tb=true;if(y===h-1)bb=true;
        const a=x+y,b=x-y;
        if(a<tl){tl=a;pTL=[x,y]}if(a>br){br=a;pBR=[x,y]}if(b>tr){tr=b;pTR=[x,y]}if(b<bl){bl=b;pBL=[x,y]}
        if(x>0&&mask[p-1]&&!lab[p-1]){lab[p-1]=n;stack[sp++]=p-1}
        if(x<w-1&&mask[p+1]&&!lab[p+1]){lab[p+1]=n;stack[sp++]=p+1}
        if(y>0&&mask[p-w]&&!lab[p-w]){lab[p-w]=n;stack[sp++]=p-w}
        if(y<h-1&&mask[p+w]&&!lab[p+w]){lab[p+w]=n;stack[sp++]=p+w}
      }
      if(area<w*h*0.1)continue;
      sides=(tb?1:0)+(bb?1:0)+(lb?1:0)+(rb?1:0);
      if(sides>=3)continue; // background
      const q=[pTL,pTR,pBR,pBL];
      const qa=Math.abs(polyArea(q));
      if(qa<w*h*0.15||qa>w*h*0.985)continue;
      const rect=area/qa;if(rect<0.55)continue;
      const score=qa*Math.min(1,rect)*(1-0.12*sides);
      if(score>bestScore){bestScore=score;bestQuad=q}
    }
  }
  if(!bestQuad)return null;
  // pad by ~1px (blur shrinks region), normalize
  return bestQuad.map(p=>[clamp(p[0]/(w-1),0,1),clamp(p[1]/(h-1),0,1)]);
}
function polyArea(q){let a=0;for(let i=0;i<4;i++){const p=q[i],n=q[(i+1)%4];a+=p[0]*n[1]-n[0]*p[1]}return a/2}
function boxBlur(src,w,h,r){
  const t=new Float32Array(w*h),o=new Float32Array(w*h);
  for(let y=0;y<h;y++){let s=0,cnt=0;const row=y*w;
    for(let x=-r;x<=r;x++){if(x>=0&&x<w){s+=src[row+x];cnt++}}
    for(let x=0;x<w;x++){t[row+x]=s/cnt;const a=x-r,b=x+r+1;if(a>=0){s-=src[row+a];cnt--}if(b<w){s+=src[row+b];cnt++}}}
  for(let x=0;x<w;x++){let s=0,cnt=0;
    for(let y=-r;y<=r;y++){if(y>=0&&y<h){s+=t[y*w+x];cnt++}}
    for(let y=0;y<h;y++){o[y*w+x]=s/cnt;const a=y-r,b=y+r+1;if(a>=0){s-=t[a*w+x];cnt--}if(b<h){s+=t[b*w+x];cnt++}}}
  return o;
}

// ---------- perspective warp ----------
function solveHomography(dst,src){ // maps dst(x,y) -> src(X,Y)
  const A=[],B=[];
  for(let i=0;i<4;i++){
    const [x,y]=dst[i],[X,Y]=src[i];
    A.push([x,y,1,0,0,0,-x*X,-y*X]);B.push(X);
    A.push([0,0,0,x,y,1,-x*Y,-y*Y]);B.push(Y);
  }
  const n=8;
  for(let i=0;i<n;i++){
    let m=i;for(let r=i+1;r<n;r++)if(Math.abs(A[r][i])>Math.abs(A[m][i]))m=r;
    [A[i],A[m]]=[A[m],A[i]];[B[i],B[m]]=[B[m],B[i]];
    const p=A[i][i]||1e-12;
    for(let r=i+1;r<n;r++){const f=A[r][i]/p;for(let c=i;c<n;c++)A[r][c]-=f*A[i][c];B[r]-=f*B[i]}
  }
  const x=new Array(n).fill(0);
  for(let i=n-1;i>=0;i--){let s=B[i];for(let c=i+1;c<n;c++)s-=A[i][c]*x[c];x[i]=s/(A[i][i]||1e-12)}
  return x;
}
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
export function isFullFrame(c){return c.every((p,i)=>Math.abs(p[0]-(i===1||i===2?1:0))<0.004&&Math.abs(p[1]-(i>=2?1:0))<0.004)}

// srcCanvas: full-res canvas of the original, corners normalized, maxSide: output cap
export function warp(srcCanvas,corners,maxSide=2400){
  const W=srcCanvas.width,H=srcCanvas.height;
  if(isFullFrame(corners))return fitCanvas(srcCanvas,maxSide);
  const P=corners.map(p=>[p[0]*(W-1),p[1]*(H-1)]);
  let ow=Math.max(dist(P[0],P[1]),dist(P[3],P[2])),oh=Math.max(dist(P[0],P[3]),dist(P[1],P[2]));
  const sc=Math.min(1,maxSide/Math.max(ow,oh));ow=Math.max(16,Math.round(ow*sc));oh=Math.max(16,Math.round(oh*sc));
  const hm=solveHomography([[0,0],[ow-1,0],[ow-1,oh-1],[0,oh-1]],P);
  const sd=srcCanvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,W,H).data;
  const out=makeCanvas(ow,oh);const ox=out.getContext('2d');const od=ox.createImageData(ow,oh);const o=od.data;
  const [a,b,c,d,e,f,g,hh]=hm;
  for(let y=0;y<oh;y++){
    for(let x=0;x<ow;x++){
      const z=g*x+hh*y+1;let X=(a*x+b*y+c)/z,Y=(d*x+e*y+f)/z;
      X=X<0?0:X>W-1.001?W-1.001:X;Y=Y<0?0:Y>H-1.001?H-1.001:Y;
      const x0=X|0,y0=Y|0,fx=X-x0,fy=Y-y0;
      const i00=(y0*W+x0)*4,i10=i00+4,i01=i00+W*4,i11=i01+4;
      const w00=(1-fx)*(1-fy),w10=fx*(1-fy),w01=(1-fx)*fy,w11=fx*fy;
      const k=(y*ow+x)*4;
      o[k]=sd[i00]*w00+sd[i10]*w10+sd[i01]*w01+sd[i11]*w11;
      o[k+1]=sd[i00+1]*w00+sd[i10+1]*w10+sd[i01+1]*w01+sd[i11+1]*w11;
      o[k+2]=sd[i00+2]*w00+sd[i10+2]*w10+sd[i01+2]*w01+sd[i11+2]*w11;
      o[k+3]=255;
    }
  }
  ox.putImageData(od,0,0);return out;
}

export function rotateCanvas(c,deg){
  deg=((deg%360)+360)%360;if(!deg)return c;
  const sw=deg===90||deg===270;const o=makeCanvas(sw?c.height:c.width,sw?c.width:c.height);const x=o.getContext('2d');
  x.translate(o.width/2,o.height/2);x.rotate(deg*Math.PI/180);x.drawImage(c,-c.width/2,-c.height/2);return o;
}

// ---------- filters ----------
export const FILTERS=[['original','Original'],['auto','Auto'],['magic','Magic'],['bw','B&W'],['gray','Gray'],['light','Lighten']];

function paperMap(d,w,h){
  const s=Math.max(4,Math.round(Math.max(w,h)/140));
  const gw=Math.ceil(w/s),gh=Math.ceil(h/s);
  let g=new Float32Array(gw*gh);
  for(let by=0;by<gh;by++)for(let bx=0;bx<gw;bx++){
    let m=0;const y1=Math.min(h,(by+1)*s),x1=Math.min(w,(bx+1)*s);
    for(let y=by*s;y<y1;y+=1)for(let x=bx*s;x<x1;x+=1){const i=(y*w+x)*4;const l=0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];if(l>m)m=l}
    g[by*gw+bx]=m;
  }
  g=boxBlur(g,gw,gh,2);g=boxBlur(g,gw,gh,2);
  const bg=new Float32Array(w*h);
  for(let y=0;y<h;y++){
    const fy=Math.min(gh-1.001,Math.max(0,y/s-0.5)),y0=fy|0,ty=fy-y0;
    for(let x=0;x<w;x++){
      const fx=Math.min(gw-1.001,Math.max(0,x/s-0.5)),x0=fx|0,tx=fx-x0;
      const a=g[y0*gw+x0],b=g[y0*gw+x0+1],c=g[(y0+1)*gw+x0],e=g[(y0+1)*gw+x0+1];
      bg[y*w+x]=(a*(1-tx)+b*tx)*(1-ty)+(c*(1-tx)+e*tx)*ty;
    }
  }
  return bg;
}
const scurve=t=>{t=clamp((t-0.08)/0.84,0,1);return t*t*(3-2*t)};

export function applyFilter(canvas,filter,bright=0,contrast=0){
  const w=canvas.width,h=canvas.height;const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(filter==='original'&&!bright&&!contrast)return canvas;
  const im=ctx.getImageData(0,0,w,h);const d=im.data;
  if(filter==='magic'||filter==='bw'||filter==='gray'){
    const bg=paperMap(d,w,h);
    for(let p=0,i=0;p<w*h;p++,i+=4){
      const b=Math.max(bg[p],50),k=255/b;
      const r=d[i]*k,g=d[i+1]*k,bl=d[i+2]*k;
      if(filter==='magic'){
        d[i]=255*scurve(r/255);d[i+1]=255*scurve(g/255);d[i+2]=255*scurve(bl/255);
      }else{
        const l=(0.299*r+0.587*g+0.114*bl)/255;
        const v=filter==='bw'?255*clamp((l-0.62)/0.28,0,1):255*scurve(l);
        d[i]=d[i+1]=d[i+2]=v;
      }
    }
  }else if(filter==='auto'){
    const lo=[0,0,0],hi=[255,255,255];
    for(let ch=0;ch<3;ch++){
      const hist=new Uint32Array(256);for(let i=ch;i<d.length;i+=16)hist[d[i]]++;
      const n=Math.ceil(d.length/16);let a=0,s=0;
      for(let v=0;v<256;v++){a+=hist[v];if(a>=n*0.01){lo[ch]=v;break}}a=0;
      for(let v=255;v>=0;v--){a+=hist[v];if(a>=n*0.01){hi[ch]=v;break}}
      if(hi[ch]-lo[ch]<30){lo[ch]=0;hi[ch]=255}
    }
    for(let i=0;i<d.length;i+=4)for(let ch=0;ch<3;ch++)d[i+ch]=clamp((d[i+ch]-lo[ch])*255/(hi[ch]-lo[ch]));
  }else if(filter==='light'){
    for(let i=0;i<d.length;i+=4)for(let ch=0;ch<3;ch++)d[i+ch]=255*Math.pow(d[i+ch]/255,0.62)*1.04;
  }
  if(bright||contrast){
    const cc=contrast*2.55,f=(259*(cc+255))/(255*(259-cc)),bb=bright*1.6;
    for(let i=0;i<d.length;i+=4)for(let ch=0;ch<3;ch++)d[i+ch]=clamp(f*(d[i+ch]-128)+128+bb);
  }
  ctx.putImageData(im,0,0);return canvas;
}
