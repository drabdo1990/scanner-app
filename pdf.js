// Minimal PDF writer: one JPEG image per page.
export async function makePDF(pages,{fit='a4'}={}){
  // pages: [{blob,w,h}]
  const enc=new TextEncoder();const parts=[];const offs=[];let pos=0;
  const push=x=>{const b=typeof x==='string'?enc.encode(x):x;parts.push(b);pos+=b.length};
  const objStart=n=>{offs[n]=pos;push(`${n} 0 obj\n`)};
  push('%PDF-1.4\n');
  const N=pages.length;
  objStart(1);push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objStart(2);push(`<< /Type /Pages /Count ${N} /Kids [${pages.map((_,i)=>`${5+3*i} 0 R`).join(' ')}] >>\nendobj\n`);
  for(let i=0;i<N;i++){
    const p=pages[i];const bytes=new Uint8Array(await p.blob.arrayBuffer());
    const img=3+3*i,cont=4+3*i,pg=5+3*i;
    let pw,ph,dw,dh,dx,dy;
    if(fit==='a4'){
      const land=p.w>p.h;pw=land?842:595;ph=land?595:842;
      const s=Math.min(pw/p.w,ph/p.h);dw=p.w*s;dh=p.h*s;dx=(pw-dw)/2;dy=(ph-dh)/2;
    }else{const s=Math.min(1,1400/Math.max(p.w,p.h))*0.75;pw=dw=p.w*s;ph=dh=p.h*s;dx=dy=0}
    objStart(img);push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);push(bytes);push('\nendstream\nendobj\n');
    const cs=`q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${dy.toFixed(2)} cm /Im0 Do Q`;
    objStart(cont);push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream\nendobj\n`);
    objStart(pg);push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw.toFixed(2)} ${ph.toFixed(2)}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${cont} 0 R >>\nendobj\n`);
  }
  const total=3+3*N;const xref=pos;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for(let n=1;n<total;n++)push(String(offs[n]).padStart(10,'0')+' 00000 n \n');
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts,{type:'application/pdf'});
}
