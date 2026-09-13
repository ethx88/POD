import argparse
import math
import os
import sys

import bpy
from mathutils import Vector


ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
OUTPUT_DIR = os.path.join(ROOT, "artifacts/material-v3/mug")


def parse_args():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--views", choices=("front", "back", "all"), default="front")
    parser.add_argument("--resolution", type=int, default=1024)
    return parser.parse_args(args)


def look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def principled_material(name, color, roughness=0.2, coat=0.32):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    bsdf = material.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["IOR"].default_value = 1.47
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.12
    return material


def make_body():
    profile = [(0.00, 0.00), (1.47, 0.00)]
    # Small quarter-circle foot bevel into a classic straight 11 oz wall.
    for step in range(1, 13):
        angle = -math.pi / 2 + (math.pi / 2) * step / 12
        profile.append((1.47 + 0.13 * math.cos(angle), 0.13 + 0.13 * math.sin(angle)))
    profile.append((1.60, 3.70))
    # One clean semicircular rolled lip, outer R 1.60 to inner R 1.45.
    for step in range(1, 25):
        angle = math.pi * step / 24
        profile.append((1.525 + 0.075 * math.cos(angle), 3.70 + 0.075 * math.sin(angle)))
    profile.extend([(1.45, 0.34), (1.41, 0.25), (1.32, 0.20), (0.00, 0.20)])
    segments = 192
    verts = []
    for radius, z in profile:
        for i in range(segments):
            angle = 2.0 * math.pi * i / segments
            verts.append((radius * math.cos(angle), radius * math.sin(angle), z))
    faces = []
    rings = len(profile)
    for row in range(rings - 1):
        for i in range(segments):
            a = row * segments + i
            b = row * segments + (i + 1) % segments
            c = (row + 1) * segments + (i + 1) % segments
            d = (row + 1) * segments + i
            faces.append((a, b, c, d))
    mesh = bpy.data.meshes.new("MugBodyMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    body = bpy.data.objects.new("MugBody", mesh)
    bpy.context.collection.objects.link(body)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    return body


def make_handle():
    curve = bpy.data.curves.new("HandleCurve", "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 24
    curve.bevel_depth = 0.23
    curve.bevel_resolution = 10
    curve.resolution_u = 32
    curve.use_fill_caps = True
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(6)
    points = [
        (1.27, 0.00, 2.88),
        (2.08, 0.00, 2.84),
        (2.68, 0.00, 2.45),
        (2.86, 0.00, 1.91),
        (2.67, 0.00, 1.32),
        (2.07, 0.00, 0.91),
        (1.27, 0.00, 0.86),
    ]
    for point, coordinate in zip(spline.bezier_points, points):
        point.co = coordinate
        point.handle_left_type = "AUTO"
        point.handle_right_type = "AUTO"
    handle = bpy.data.objects.new("MugHandle", curve)
    bpy.context.collection.objects.link(handle)
    bpy.context.view_layer.objects.active = handle
    handle.select_set(True)
    bpy.ops.object.convert(target="MESH")
    handle = bpy.context.object
    handle.name = "MugHandle"
    for polygon in handle.data.polygons:
        polygon.use_smooth = True
    return handle


def add_connector(name, location, scale):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, location=location)
    connector = bpy.context.object
    connector.name = name
    connector.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for polygon in connector.data.polygons:
        polygon.use_smooth = True
    return connector


def union_into(body, operand):
    modifier = body.modifiers.new(name=f"Union_{operand.name}", type="BOOLEAN")
    modifier.operation = "UNION"
    modifier.solver = "EXACT"
    modifier.object = operand
    bpy.context.view_layer.objects.active = body
    body.select_set(True)
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.data.objects.remove(operand, do_unlink=True)


def build_mug():
    body = make_body()
    handle = make_handle()
    # The handle tube terminates well inside the wall. Voxel remeshing then
    # creates a continuous ceramic saddle without visible connector bulbs.
    for operand in (handle,):
        union_into(body, operand)
    body.name = "Mug11oz_NewGeometry"
    bpy.context.view_layer.objects.active = body
    body.select_set(True)
    body.data.remesh_voxel_size = 0.014
    body.data.remesh_voxel_adaptivity = 0.0
    bpy.ops.object.voxel_remesh()
    smooth = body.modifiers.new(name="SculptSurface", type="SMOOTH")
    smooth.factor = 0.11
    smooth.iterations = 3
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    for polygon in body.data.polygons:
        polygon.use_smooth = True
    return body


def add_area(name, location, energy, size, target=(0, 0, 1.8)):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.shape = "DISK"
    data.size = size
    light = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(light)
    light.location = location
    look_at(light, target)
    return light


def make_cyclorama(material):
    profile = [(-10.0, 0.0), (2.0, 0.0)]
    for step in range(1, 17):
        angle = -math.pi / 2 + (math.pi / 2) * step / 16
        profile.append((2.0 + 3.0 * math.cos(angle), 3.0 + 3.0 * math.sin(angle)))
    profile.append((5.0, 10.0))
    verts = []
    for y, z in profile:
        verts.extend([(-12.0, y, z), (12.0, y, z)])
    faces = []
    for row in range(len(profile) - 1):
        a = row * 2
        faces.append((a, a + 1, a + 3, a + 2))
    mesh = bpy.data.meshes.new("StudioCycloramaMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    floor = bpy.data.objects.new("StudioFloor", mesh)
    bpy.context.collection.objects.link(floor)
    floor.data.materials.append(material)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    return floor


def setup_scene(resolution):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 64
    scene.cycles.use_denoising = True
    scene.cycles.seed = 7319
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.render.resolution_x = resolution
    scene.render.resolution_y = resolution
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = True
    scene.render.fps = 24
    scene.world.color = (0.06, 0.06, 0.06)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0

    mug = build_mug()
    white = principled_material("GlazeWhite", (1.0, 1.0, 1.0), 0.25, 0.15)
    black = principled_material("GlazeBlack", (0.0, 0.0, 0.0), 0.25, 0.15)
    coverage = principled_material("CoverageWhite", (1.0, 1.0, 1.0), 1.0, 0.0)
    mug.data.materials.append(white)

    floor_mat = principled_material("StudioGray", (0.62, 0.62, 0.62), 0.82, 0.0)
    floor = make_cyclorama(floor_mat)

    add_area("KeySoftbox", (-4.8, -5.4, 7.4), 470, 6.5)
    add_area("FillSoftbox", (4.8, -2.0, 5.2), 250, 5.5)
    add_area("RimSoftbox", (1.5, 4.2, 6.0), 320, 5.0)

    camera_data = bpy.data.cameras.new("Camera")
    camera = bpy.data.objects.new("Camera", camera_data)
    bpy.context.collection.objects.link(camera)
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = 5.7
    camera_data.sensor_width = 36
    camera.location = (0.0, -10.8, 4.4)
    look_at(camera, (0.62, 0.0, 1.82))
    scene.camera = camera
    return scene, mug, floor, camera, white, black, coverage


def render_pass(scene, mug, floor, material, output, studio=False):
    mug.data.materials.clear()
    mug.data.materials.append(material)
    mug.visible_camera = True
    mug.visible_shadow = True
    floor.visible_camera = studio
    scene.render.film_transparent = not studio
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)


def render_background(scene, mug, floor, material, output):
    mug.data.materials.clear()
    mug.data.materials.append(material)
    mug.visible_camera = False
    mug.visible_shadow = True
    floor.visible_camera = True
    scene.render.film_transparent = False
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)
    mug.visible_camera = True


def render_view(scene, mug, floor, camera, materials, view):
    white, black, coverage = materials
    if view == "front":
        camera.location = (0.0, -10.8, 4.4)
    else:
        camera.location = (0.0, 10.8, 4.4)
    look_at(camera, (0.62, 0.0, 1.82))
    render_pass(scene, mug, floor, white, os.path.join(OUTPUT_DIR, f"white-{view}.png"))
    render_pass(scene, mug, floor, black, os.path.join(OUTPUT_DIR, f"black-{view}.png"))
    render_pass(scene, mug, floor, coverage, os.path.join(OUTPUT_DIR, f"coverage-{view}.png"))
    render_pass(scene, mug, floor, white, os.path.join(OUTPUT_DIR, f"studio-{view}.png"), studio=True)
    render_background(scene, mug, floor, white, os.path.join(OUTPUT_DIR, f"background-{view}.png"))


def main():
    args = parse_args()
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    scene, mug, floor, camera, white, black, coverage = setup_scene(args.resolution)
    views = ("front", "back") if args.views == "all" else (args.views,)
    for view in views:
        render_view(scene, mug, floor, camera, (white, black, coverage), view)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUTPUT_DIR, "mug-studio-v3.blend"))


if __name__ == "__main__":
    main()
