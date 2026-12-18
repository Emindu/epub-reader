export function fixture(reference=false){
  const columns=['Left starts at the beginning.','Left continues on another line.','Left ends in this sentence.'].map((line,i)=>
    'BT /F1 12 Tf 60 '+(245-i*16)+' Td ('+line+') Tj 270 0 Td (Right paragraph number '+i+' follows.) Tj ET\n').join('');
  const table=['Item','Value A','Value B'].map((cell,i)=>
    'BT /F1 12 Tf 60 '+(245-i*16)+' Td ('+cell+') Tj 135 0 Td ('+(i?'123':'Count')+') Tj 135 0 Td ('+(i?'456':'Total')+') Tj ET\n').join('');
  const pages=[1,2,3,4,5];
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>',
    '<< /Type /Pages /Kids [6 0 R 8 0 R 10 0 R 12 0 R 14 0 R] /Count 5 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>',
    '<< /Title (An introduction) /Parent 4 0 R /Dest [8 0 R /Fit] >>'
  ];
  for(const i of pages){
    const stream='BT /F1 9 Tf 70 762 Td (Technical review) Tj ET\n'+(i===3?columns:i===4?table:'')+'0.2 0.3 0.4 rg BT /F1 12 Tf 68 700 Td (CHAPTER  '+i+') Tj /F1 26 Tf 0 -50 Td (Patterns and probability) Tj /F1 15 Tf 0 -48 Td (Evidence changes our predictions.) Tj 0 -26 Td (A short introduction to Bayesian reasoning.) Tj ET\n0.86 0.91 0.88 rg 68 318 450 210 re f\n0.2 0.4 0.35 RG 2 w 90 350 m 175 408 l 220 372 l 300 490 l 410 432 l 488 507 l S\n';
    const extra=reference&&i===5?'BT /F1 15 Tf 68 270 Td (References [1] Prior distributions) Tj ET\n':'';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(objects.length+2)+' 0 R >>',
      '<< /Length '+(stream+extra).length+' >>\nstream\n'+stream+extra+'endstream');
  }
  let data='%PDF-1.4\n',xref='0000000000 65535 f \n';
  for(const [i,o] of objects.entries()){
    xref+=String(data.length).padStart(10,'0')+' 00000 n \n';
    data+=(i+1)+' 0 obj\n'+o+'\nendobj\n';
  }
  data+='xref\n0 '+(objects.length+1)+'\n'+xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+data.length+'\n%%EOF';
  return Array.from(new TextEncoder().encode(data));
}
