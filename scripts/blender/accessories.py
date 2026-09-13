"""Original POD accessories. Run with Blender --background --python this_file."""
import bpy
import math
from mathutils import Vector
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'public/models'
ART = ROOT / 'artifacts/blender'
OUT.mkdir(parents=True, exist_ok=True)
ART.mkdir(parents=True, exist_ok=True)


def material(name, color, roughness):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*color, 1)
    m.use_nodes = True
    p = m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Roughness'].default_value = roughness
    if roughness > .5:
        p.inputs['Sheen Weight'].default_value = .22
        noise = m.node_tree.nodes.new('ShaderNodeTexNoise')
        noise.inputs['Scale'].default_value = 210
        bump = m.node_tree.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = .16
        bump.inputs['Distance'].default_value = .012
        m.node_tree.links.new(noise.outputs['Fac'], bump.inputs['Height'])
        m.node_tree.links.new(bump.outputs['Normal'], p.inputs['Normal'])
    return m


def mesh(name, vertices, faces, mats, indices=None, uv=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(vertices, [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    for m in mats:
        me.materials.append(m)
    for i, face in enumerate(me.polygons):
        face.use_smooth = True
        if indices:
            face.material_index = indices[i]
    if uv:
        layer = me.uv_layers.new(name='PrintUV')
        for face in me.polygons:
            for loop in face.loop_indices:
                layer.data[loop].uv = uv[face.index][list(face.loop_indices).index(loop)]
    return ob


def reset():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for blocks in [bpy.data.meshes,bpy.data.curves,bpy.data.cameras,bpy.data.lights,bpy.data.materials]:
        for block in list(blocks):
            if block.users==0:blocks.remove(block)


def mug():
    # Revolved continuous ceramic cross-section, with a rounded lip and closed base.
    porcelain = material('Fabric', (.79, .76, .68), .23)
    front = material('PrintFront', (.79, .76, .68), .23)
    back = material('PrintBack', (.79, .76, .68), .23)
    profile = [(0, -1.45), (.92, -1.45), (1.16, -1.45), (1.25, -1.42), (1.29, -1.36), (1.30, -1.25),
               (1.31, -.95), (1.33, -.5), (1.35, 0), (1.37, .5), (1.39, 1), (1.40, 1.30),
               (1.40, 1.40), (1.38, 1.445), (1.33, 1.46), (1.28, 1.445), (1.255, 1.40),
               (1.25, 1.28), (1.24, .95), (1.22, .5), (1.20, 0), (1.18, -.5), (1.16, -1.10),
               (1.13, -1.18), (1.04, -1.22), (0, -1.22)]
    n = 160
    verts, faces, indices, uvs = [], [], [], []
    for r, z in profile:
        for j in range(n + 1):
            a = 2 * math.pi * j / n - math.pi / 2
            verts.append((r * math.sin(a), -r * math.cos(a), z))
    for k in range(len(profile)-1):
        for j in range(n):
            faces.append((k*(n+1)+j, k*(n+1)+j+1, (k+1)*(n+1)+j+1, (k+1)*(n+1)+j))
            printable = 5 <= k <= 10
            side = 1 if j < n/2 else 2
            indices.append(side if printable else 0)
            u0 = (j % (n//2))/(n//2)
            u1 = u0 + 2/n
            # Front center maps to u=.5; back reads left to right from rear.
            v0 = (profile[k][1] + 1.45) / 2.91
            v1 = (profile[k+1][1] + 1.45) / 2.91
            uvs.append(((u0,v0),(u1,v0),(u1,v1),(u0,v1)))
    body = mesh('CeramicBody', verts, faces, [porcelain,front,back], indices, uvs)
    sub=body.modifiers.new('Polished ceramic', 'SUBSURF'); sub.levels=1
    # Elliptical handle with broad attachments disappearing into the ceramic wall.
    verts, faces = [], []
    n, sides = 96, 20
    for i in range(n+1):
        t=math.pi*.5 + math.pi*i/n
        x=1.32 - .99*math.cos(t)
        z=1.00*math.sin(t)
        tangent=Vector((.99*math.sin(t),0,math.cos(t))).normalized()
        normal=Vector((tangent.z,0,-tangent.x))
        radius=.175 + .065*abs(math.sin(t))**6
        for j in range(sides):
            a=2*math.pi*j/sides
            p=Vector((x,0,z))+normal*(math.cos(a)*radius)+Vector((0,1,0))*(math.sin(a)*radius)
            verts.append(tuple(p))
    for i in range(n):
        for j in range(sides):
            faces.append((i*sides+j,i*sides+(j+1)%sides,(i+1)*sides+(j+1)%sides,(i+1)*sides+j))
    mesh('RoundedHandle', verts, faces, [porcelain])


def tote():
    fabric=material('Fabric', (.64,.54,.38), .87)
    front=material('PrintFront', (.64,.54,.38), .87)
    back=material('PrintBack', (.64,.54,.38), .87)
    stitch=material('Rib', (.60,.50,.34), .9)
    n, rows=160, 65
    verts, faces, indices, uvs=[],[],[],[]
    rest=[]
    for k in range(rows+1):
        v=k/rows
        z=-1.75+2.85*v
        for j in range(n+1):
            a=2*math.pi*j/n-math.pi/2
            sn,cs=math.sin(a),math.cos(a)
            x=1.28*math.copysign(abs(sn)**.55,sn)
            y=-.36*math.copysign(abs(cs)**.68,cs)
            x*=.88+.12*v+.014*math.sin(v*8+sn*3)
            rest.append((x,z))
            # Canvas gathers at strap anchors, becoming broad soft folds below.
            folds=.052*math.sin(9*x+1.7*v)+.026*math.sin(17*x-5*v)+.028*math.sin(3*x+12*v)
            folds += .055*math.sin(15*v+5*x)*math.exp(-((abs(x)-.87)/.25)**2)*math.sin(math.pi*v)
            y+=math.copysign(1,y)*folds*abs(cs)**.8*(.4+.6*math.sin(math.pi*v)**.5)
            zz=z+.035*math.sin(6*x+1)*v**7 - .12*(1-min(1,abs(x)/1.2)**2)*v**8
            zz += .065*(abs(x)/1.28)**2*(1-v)**8
            verts.append((x,y,zz))
    for k in range(rows):
        for j in range(n):
            faces.append((k*(n+1)+j,k*(n+1)+j+1,(k+1)*(n+1)+j+1,(k+1)*(n+1)+j))
            indices.append(1 if j<n/2 else 2)
            quad=[rest[a] for a in faces[-1]]
            uvs.append([((p[0]/2.56+.5) if j<n/2 else (.5-p[0]/2.56), (p[1]+1.75)/2.85) for p in quad])
    body=mesh('CanvasBag',verts,faces,[fabric,front,back],indices,uvs)
    sol=body.modifiers.new('Canvas thickness','SOLIDIFY');sol.thickness=.015
    sub=body.modifiers.new('Soft canvas','SUBSURF');sub.levels=1
    # Sewn bottom closes the bag. Slight curved sag avoids a rigid box edge.
    bottom=mesh('Bottom seam',[(0,0,-1.76)]+verts[:n],[(0,j+1,(j+1)%n+1) for j in range(n)],[fabric])
    # Broad flat woven handles, rolled around the shoulder arc.
    for back_side in [False,True]:
        verts,faces=[],[]
        s=1 if back_side else -1
        for i in range(101):
            t=math.pi*i/100
            x=-.74*math.cos(t)
            z=.65+2.15*math.sin(t)**.78
            y=s*(.39+.085*math.sin(t))
            tangent=Vector((.74*math.sin(t),0,2.15*.78*max(.001,math.sin(t))**(-.22)*math.cos(t))).normalized()
            across=Vector((tangent.z,0,-tangent.x))
            for j in range(5):
                p=Vector((x,y,z))+across*((j/4-.5)*.18)
                p.y+=s*.012*math.sin(math.pi*j/4)
                verts.append(tuple(p))
        for i in range(100):
            for j in range(4):
                faces.append((i*5+j,i*5+j+1,(i+1)*5+j+1,(i+1)*5+j))
        ob=mesh('BackHandle' if back_side else 'FrontHandle',verts,faces,[stitch])
        sol=ob.modifiers.new('Strap thickness','SOLIDIFY');sol.thickness=.022
        bevel=ob.modifiers.new('Woven edge','BEVEL');bevel.width=.006;bevel.segments=2
    # Double topstitch along the curved opening.
    for offset in [.04,.10]:
        curve=bpy.data.curves.new('Topstitch','CURVE');curve.dimensions='3D';curve.bevel_depth=.004;curve.bevel_resolution=2
        sp=curve.splines.new('POLY');sp.points.add(n-1)
        for j in range(n):
            p=body.data.vertices[rows*(n+1)+j].co.copy();p.z-=offset;p.y*=1.028
            sp.points[j].co=(*p,1)
        sp.use_cyclic_u=True
        ob=bpy.data.objects.new('Topstitch',curve);bpy.context.collection.objects.link(ob);ob.data.materials.append(stitch)


def studio(kind):
    products=list(bpy.context.scene.objects)
    bpy.context.view_layer.update()
    corners=[ob.matrix_world@Vector(c) for ob in products for c in ob.bound_box]
    low=Vector(tuple(min(p[i] for p in corners) for i in range(3)))
    high=Vector(tuple(max(p[i] for p in corners) for i in range(3)))
    midpoint=(low+high)/2
    bpy.ops.object.select_all(action='DESELECT')
    for ob in products:
        ob.select_set(True)
    bpy.context.view_layer.objects.active=products[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/f'{kind}.glb'),use_selection=True,export_format='GLB',export_apply=True)
    scene=bpy.context.scene
    scene.render.engine='CYCLES'
    scene.cycles.samples=32
    scene.cycles.use_denoising=True
    scene.world.color=(.3,.3,.3)
    world=scene.world;world.use_nodes=True
    world.node_tree.nodes['Background'].inputs[0].default_value=(.68,.68,.68,1)
    world.node_tree.nodes['Background'].inputs[1].default_value=.45
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0,0,low.z-.025))
    bpy.context.object.name='StudioFloor';bpy.context.object.data.materials.append(material('Studio',(.78,.76,.71),.8))
    for loc,power,size in [((-4,-5,6),600,5),((4,-1,4),350,4),((1,4,5),500,3)]:
        bpy.ops.object.light_add(type='AREA',location=loc)
        light=bpy.context.object;light.data.energy=power;light.data.shape='DISK';light.data.size=size
        light.rotation_euler=(Vector((0,0,.1))-light.location).to_track_quat('-Z','Y').to_euler()
    bpy.ops.object.camera_add(location=midpoint+Vector((3.6,-10,2.6)))
    camera=bpy.context.object
    target=midpoint
    camera.rotation_euler=(target-camera.location).to_track_quat('-Z','Y').to_euler()
    camera.data.type='ORTHO';camera.data.ortho_scale=max(high.z-low.z,(high.x-low.x)*.95+(high.y-low.y)*.35)*1.22
    scene.camera=camera
    scene.render.resolution_x=1000;scene.render.resolution_y=1000;scene.render.resolution_percentage=100
    bpy.ops.wm.save_as_mainfile(filepath=str(ART/f'{kind}.blend'))
    scene.render.filepath=str(ART/f'{kind}.png')
    bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    for kind, builder in [('mug',mug),('tote',tote)]:
        reset();builder();studio(kind)
