/** @typedef {{type:'spin',turn:number,boost:number,reverse:boolean} |
 * {type:'pump',x:number,y:number,beat:number,boost:number} |
 * {type:'marquee',speed:number,boost:number,reverse:boolean} |
 * {type:'parallax'|'pointer',x:number,y:number} |
 * {type:'scrub',rotate?:number,x?:number,y?:number,scale?:number} |
 * {type:'reveal',from:'bottom'|'top'|'left'|'right'|'center'|'fade',duration:number} |
 * {type:'swap',duration:number} | {type:'compare',value:number}} Motion */

/** @param {Motion} motion */
export function motionLabel(motion) {
  switch (motion.type) {
    case 'spin': return ['spin', motion.turn + '초', '가속 ' + motion.boost, ...(motion.reverse ? ['역방향'] : [])].join(' · ');
    case 'pump': return `pump · ${motion.x}, ${motion.y}px · ${motion.beat}초 · 가속 ${motion.boost}`;
    case 'marquee': return ['marquee', motion.speed + 'px/초', '가속 ' + motion.boost, ...(motion.reverse ? ['역방향'] : [])].join(' · ');
    case 'parallax': case 'pointer': return `${motion.type} · ${motion.x}, ${motion.y}px`;
    case 'scrub': return ['scrub', ...Object.entries(motion).filter(([key]) => key !== 'type').map(([key, value]) => key + ' ' + value)].join(' · ');
    case 'reveal': return `reveal · ${motion.from} · ${motion.duration}초`;
    case 'swap': return `swap · ${motion.duration}초`;
    case 'compare': return `compare · ${motion.value}%`;
  }
}
