"""Adapt Margaret Toigo's CC0 sweater topology into POD fleece blanks."""
import bpy
import math
import sys
from pathlib import Path
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
from accessories import material, mesh, reset, studio, ROOT, OUT, ART


def body(kind):
    source = ROOT / 'assets/sources/toigo-fisherman-sweater/sweater_fisherman.obj'
    vertices, faces = [], []
    for line in source.read_text().splitlines():
        if line.startswith('v '):
            x, y, z = map(float, line.split()[1:4])
            # Flatten the fitted waist and lower the sleeve pose for a relaxed blank.
            x *= 1.07 if abs(x) < 2.1 else 1
            if abs(x) > 2.0:
                sign = 1 if x > 0 else -1
                dx, dy = abs(x)-2.0, y-5.7
                a = -.19
                x = sign*(2.0+dx*math.cos(a)-dy*math.sin(a))
                y = 5.7+dx*math.sin(a)+dy*math.cos(a)
            vertices.append((x*.70, -z*.70, (y-4.2)*.70))
        elif line.startswith('f '):
            faces.append(tuple(int(v.split('/')[0])-1 for v in line.split()[1:]))
    mats = [material('Fabric',(.47,.51,.42),.88),material('PrintFront',(.47,.51,.42),.88),material('PrintBack',(.47,.51,.42),.88),material('Rib',(.43,.47,.38),.92)]
    ob=mesh('FleeceBody',vertices,faces,mats)
    # Preserve planar artwork coordinates before local drape deformation.
    uv=ob.data.uv_layers.new(name='PrintUV')
    for p in ob.data.polygons:
        center=p.center
        front=p.normal.y < 0
        p.material_index=(1 if front else 2) if abs(center.x)<1.47 and abs(p.normal.y)>.35 else 0
        if (abs(center.x)<1.48 and center.z < -1.22) or (abs(center.x)>.9 and center.z < -1.6):p.material_index=3
        for li in p.loop_indices:
            co=ob.data.vertices[ob.data.loops[li].vertex_index].co
            uv.data[li].uv=((co.x/2.95+.5) if front else (.5-co.x/2.95),(co.z+1.30)/3.05)
    bpy.context.view_layer.objects.active=ob
    sub=ob.modifiers.new('Drape resolution','SUBSURF');sub.levels=1
    bpy.ops.object.modifier_apply(modifier=sub.name)
    # A soft, garment-scale pucker changes surface normals and printed artwork together.
    for v in ob.data.vertices:
        x,y,z=v.co
        if abs(x)<1.55:
            v.co.x *= 1+.14*math.exp(-((z+.42)/.75)**2)
            side_mask=min(1,abs(x)/1.45)**2
            hem_mask=math.exp(-((z+1.03)/.30)**2)
            fold=.008*math.sin(x*10+z*2)*side_mask
            for offset,amp in [(0,.043),(.24,-.028)]:
                d=z-(.43-.82*(1.42-abs(x))+offset)
                fold+=amp*(math.exp(-(d/.052)**2)-.6*math.exp(-((d+.066)/.07)**2))*side_mask
            for cx,amp in [(-1.13,.04),(-.73,-.038),(-.22,.020),(.47,-.029),(1.03,.045)]:
                d=x-cx-.06*math.sin(z*3+cx)
                fold+=amp*math.exp(-(d/.07)**2)*hem_mask
            v.co.y += (-1 if y<-.15 else 1)*fold
        else:
            v.co.y += .026*math.sin(abs(x)*29+z*8)*math.exp(-((abs(x)-2.30)/.32)**2)
    sub=ob.modifiers.new('Smooth fleece','SUBSURF');sub.levels=1
    sol=ob.modifiers.new('Fleece thickness','SOLIDIFY');sol.thickness=.018;sol.offset=-1
    return ob,mats


def hood(mats):
    # A folded hood behind the neck: elliptical shell with a real open face.
    vertices,faces=[],[]
    rings,n=36,64
    for k in range(rings+1):
        v=k/rings
        # bottom neck -> crown, leaving the forward arc open
        z=1.23+1.78*v
        width=.88*math.sin(math.pi*(.18+.81*v))**.60
        depth=.75*math.sin(math.pi*(.20+.79*v))**.66
        for j in range(n+1):
            a=math.radians(-125+250*j/n)
            x=width*math.sin(a)
            y=.20+depth*math.cos(a)
            zz=z+.045*math.sin(a*4+v*6)*math.sin(math.pi*v)
            vertices.append((x,y,zz))
    for k in range(rings):
        for j in range(n):
            a=k*(n+1)+j
            faces.append((a,a+1,a+n+2,a+n+1))
    ob=mesh('LinedHood',vertices,faces,[mats[0]])
    sol=ob.modifiers.new('Double layer hood','SOLIDIFY');sol.thickness=.032
    sub=ob.modifiers.new('Soft hood','SUBSURF');sub.levels=1
    # Rolled opening binding follows the hood edge, never floats off the surface.
    for j in [0,n]:
        curve=bpy.data.curves.new('Hood binding','CURVE');curve.dimensions='3D';curve.bevel_depth=.022;curve.bevel_resolution=3
        sp=curve.splines.new('POLY');sp.points.add(rings)
        for k in range(rings+1):sp.points[k].co=(*vertices[k*(n+1)+j],1)
        cb=bpy.data.objects.new('HoodBinding',curve);bpy.context.collection.objects.link(cb);cb.data.materials.append(mats[3])


def pocket(mats, body):
    vertices,faces=[],[]
    nx,ny=40,16
    evaluated=body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    for j in range(ny+1):
        v=j/ny
        w=.81-.18*v
        for i in range(nx+1):
            u=i/nx*2-1
            x=u*w;z=-1.05+.73*v
            # Match the relaxed belly, standing off enough to retain the pouch opening.
            hit,loc,normal,_=evaluated.ray_cast(Vector((x,-5,z)),Vector((0,1,0)))
            y=(loc.y if hit else -.90)-.032-.055*math.sin(math.pi*v)*math.cos(u*1.3)
            vertices.append((x,y,z))
    for j in range(ny):
        for i in range(nx):
            a=j*(nx+1)+i;faces.append((a,a+1,a+nx+2,a+nx+1))
    ob=mesh('KangarooPocket',vertices,faces,[mats[0]])
    sol=ob.modifiers.new('Pocket thickness','SOLIDIFY');sol.thickness=.009
    sub=ob.modifiers.new('Pocket smoothing','SUBSURF');sub.levels=1


def cords(mats, body):
    evaluated=body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    for side in [-1,1]:
        curve=bpy.data.curves.new('Cotton drawcord','CURVE');curve.dimensions='3D';curve.bevel_depth=.018;curve.bevel_resolution=3
        sp=curve.splines.new('BEZIER');sp.bezier_points.add(4)
        for i,p in enumerate(sp.bezier_points):
            t=i/4;x=side*(.45+.025*math.sin(t*6));z=1.54-1.10*t
            hit,loc,normal,_=evaluated.ray_cast(Vector((x,-5,z)),Vector((0,1,0)))
            p.co=(x,(loc.y if hit else -.7)-.04,z);p.handle_left_type='AUTO';p.handle_right_type='AUTO'
        cb=bpy.data.objects.new('Drawcord',curve);bpy.context.collection.objects.link(cb);cb.data.materials.append(mats[3])


if __name__=='__main__':
    for kind in ['sweatshirt','hoodie']:
        reset();ob,mats=body(kind)
        if kind=='hoodie':hood(mats);pocket(mats,ob);cords(mats,ob)
        studio(kind)
