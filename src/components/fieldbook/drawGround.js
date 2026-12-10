// A two-ink pavilion engraving, drawn at the size of the match card.
export function drawGround(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const pixel = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = width * pixel;
  canvas.height = height * pixel;
  const scale = Math.max(width / 640, height / 295);
  ctx.setTransform(scale * pixel, 0, 0, scale * pixel, (width - 640 * scale) * pixel / 2, (height - 295 * scale) * pixel / 2);
  const ink = '#163f32', paper = '#f8f3e9', mid = '#b7cabc';
  let seed = 112;
  function random() { seed = seed * 16807 % 2147483647; return seed / 2147483647; }
  function shape(points, fill, stroke = ink, weight = 1) {
    ctx.beginPath();
    points.forEach(([x,y], i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    if(fill){ctx.closePath();ctx.fillStyle=fill;ctx.fill();}
    if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=weight;ctx.stroke();}
  }
  function line(x,y,u,v,color=ink,weight=1){shape([[x,y],[u,v]],null,color,weight);}
  function oval(x,y,rx,ry,fill,stroke){
    ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,2*Math.PI);
    if(fill){ctx.fillStyle=fill;ctx.fill();}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=1;ctx.stroke();}
  }
  oval(463,89,53,53,'#efe0bd');
  for(let i=0;i<125;i++){const x=random()*680,y=42+random()*138;line(x,y,x+random()*13,y,'#e3d7ba',.55);}
  // The tree line sits behind the long members' stand.
  for(let i=0;i<100;i++){
    const x=i*7-20,y=153-9*Math.sin(i/7)-random()*12,r=8+random()*11;
    oval(x,y,r,r,mid);for(let j=0;j<10;j++){const u=x+(random()-.5)*r*1.5,v=y+(random()-.5)*r;line(u,v,u-3,v+4,ink,.6);}
  }
  shape([[-15,164],[658,145],[660,300],[-15,300]],'#d7e3d9');
  function stand(x,y,w,h){
    shape([[x,y],[x+w,y],[x+w,y+h],[x,y+h]],paper);
    shape([[x-8,y],[x+14,y-17],[x+w-16,y-17],[x+w+8,y]],ink);
    for(let u=x+14;u<x+w-12;u+=5)line(u,y-15,u-15,y-2,mid,.8);
    shape([[x+3,y+4],[x+w-3,y+4],[x+w-3,y+h-9],[x+3,y+h-9]],ink);
    for(let u=x+5;u<x+w;u+=12){line(u,y+3,u,y+h-7,paper,2);line(u+1,y+h-8,u+11,y+7,mid,.8);}
    for(let v=y+h-7;v<y+h;v+=3)line(x,v,x+w,v);
  }
  stand(190,128,150,31);stand(405,127,154,31);stand(329,110,84,48);
  shape([[321,109],[371,74],[422,109]],ink);
  shape([[331,108],[371,80],[410,108]],paper);
  oval(371,96,6,6,paper,ink);line(371,92,371,96);line(371,96,375,97);
  line(371,75,371,43);shape([[372,43],[398,48],[372,53]],ink);
  for(let i=-10;i<660;i+=6)line(i,166,i,174,ink,1.4);
  line(-10,168,660,168);line(-10,172,660,172);
  // Curved mowing stripes follow the boundary of the oval.
  ctx.save();ctx.beginPath();ctx.rect(-1,175,650,122);ctx.clip();
  for(let i=0;i<8;i++){ctx.beginPath();ctx.ellipse(335,153,150+i*86,28+i*18,0,0,Math.PI);ctx.strokeStyle=i%2?'#cad9ce':'#bacdbf';ctx.lineWidth=9;ctx.stroke();}
  for(let i=0;i<800;i++){const x=random()*660,y=175+random()*130;line(x,y,x+2+random()*9,y-.8,'#93ad9b',.65);}
  ctx.restore();
  shape([[267,208],[324,201],[377,211],[309,221]],'#ebdfc2',ink,.65);
  line(280,208,314,217,paper,1.8);line(318,203,360,212,paper,1.8);
  function player(x,y,s,bat){
    ctx.save();ctx.translate(x,y);ctx.scale(s,s);
    oval(0,-10,1.8,2,ink);shape([[-1,-8],[2,-8],[3,-3],[-2,-3]],paper,ink,.9);
    line(-1,-3,-3,2,ink,1.2);line(2,-3,4,2,ink,1.2);line(1,-7,5,-5,ink,1);
    if(bat)line(5,-5,9,1,ink,1.8);ctx.restore();
  }
  [[278,208,.84,true],[358,210,.88],[449,202,.7],[197,229,1.05],[515,247,1.2],[120,188,.6],[355,179,.55]].forEach(p=>player(...p));
  // Soften the open end of the plate where it meets the typeset score.
  const fade=ctx.createLinearGradient(0,0,102,0);fade.addColorStop(0,'#ffffff');fade.addColorStop(1,'#ffffff00');ctx.fillStyle=fade;ctx.fillRect(0,0,104,300);
}

