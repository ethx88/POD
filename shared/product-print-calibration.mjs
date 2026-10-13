// Normalized stage coordinates for the generated fixed-angle native-alpha assets.
// These are print regions, never silhouette masks. Keep them away from seams,
// closures and openings. Source/compiler visual QA must precede local publish.
const quad = (l,t,r,b) => [{x:l,y:t},{x:r,y:t},{x:r,y:b},{x:l,y:b}];
const pair = (bounds, options={}) => ({front:{quad:quad(...bounds),...options},back:{quad:quad(...bounds),...options}});
export const NEW_PRINT_CALIBRATION = {
  pillow: pair([.23,.25,.77,.75], {displacement:1.25,cylindricalArc:.8,cylindricalSag:.012,verticalArc:.7}),
  blanket: pair([.27,.16,.73,.84], {displacement:1.6}),
  tumbler: {
    front:{quad:[{x:.335,y:.25},{x:.665,y:.25},{x:.645,y:.84},{x:.355,y:.84}],displacement:.15,cylindricalArc:1.8,cylindricalSag:.023},
    back:{quad:[{x:.335,y:.25},{x:.665,y:.25},{x:.645,y:.84},{x:.355,y:.84}],displacement:.15,cylindricalArc:1.8,cylindricalSag:.023},
  },
  'water-bottle': pair([.39,.38,.61,.85], {displacement:.12,cylindricalArc:1.75,cylindricalSag:.02}),
  mousepad: pair([.14,.21,.86,.79], {displacement:.15}),
  notebook: {front:{quad:quad(.27,.14,.72,.85),displacement:.08},back:{quad:quad(.26,.14,.71,.85),displacement:.08}},
  'phone-case': pair([.33,.36,.67,.85], {displacement:.08}),
  cap: {front:{quad:quad(.33,.32,.67,.56),displacement:.6,cylindricalArc:1.4,cylindricalSag:-.04,verticalArc:.65},back:{quad:quad(.36,.3,.64,.45),displacement:.6}},
  apron: pair([.36,.43,.64,.76], {displacement:1}),
  towel: pair([.33,.16,.67,.84], {displacement:1.25}),
  doormat: pair([.15,.28,.85,.72], {displacement:.7}),
  coaster: pair([.24,.24,.76,.76], {displacement:.04}),
  canvas: pair([.22,.13,.78,.87], {displacement:.25}),
  ornament: pair([.265,.29,.735,.76], {displacement:.04}),
  'cosmetic-pouch': pair([.20,.34,.80,.70], {displacement:1,cylindricalArc:.45,cylindricalSag:.008,verticalArc:.45}),
  backpack: {
    front:{quad:quad(.33,.31,.67,.58),displacement:1.1,cylindricalArc:.7,cylindricalSag:.01,verticalArc:.3,
      occlusions:[quad(.25,.224,.75,.286),quad(.247,.620,.75,.657),quad(.244,.643,.280,.717)]},
    back:{quad:quad(.33,.31,.67,.58),displacement:1.1},
  },
  socks: {front:{quad:quad(.218,.20,.409,.63),displacement:1.4,cylindricalArc:1.4,cylindricalSag:.008},back:{quad:quad(.578,.20,.773,.63),displacement:1.4,cylindricalArc:1.4,cylindricalSag:.008}},
  calendar: pair([.22,.18,.78,.87],{displacement:0}),
  'bucket-hat': pair([.31,.34,.69,.54],{displacement:.9,cylindricalArc:1.65,cylindricalSag:-.025,verticalArc:.65}),
  'pet-bowl': pair([.18,.40,.82,.63],{displacement:.05,cylindricalArc:2.1,cylindricalSag:.012}),
};
export const newPrintZones = () => Object.fromEntries(Object.entries(NEW_PRINT_CALIBRATION).map(([kind,views])=>[kind,Object.fromEntries(Object.entries(views).map(([view,{quad:q}])=>[view,[Math.min(...q.map(p=>p.x)),Math.min(...q.map(p=>p.y)),Math.max(...q.map(p=>p.x)),Math.max(...q.map(p=>p.y))]]))]));
