"""Build the POD Studio relaxed cotton T-shirt.

Run with:
    blender --background --python scripts/blender/garment.py

The continuous base topology is MargaretToigo's CC0 MakeHuman asset:
http://www.makehumancommunity.org/node/1203
The bundled OBJ and MHClothes metadata retain the original provenance.
"""

from __future__ import annotations

import math
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets" / "sources" / "toigo-basic-tshirt" / "t_shirt_basic_tucked.obj"
OUT_DIR = ROOT / "artifacts" / "blender"
MODEL_DIR = ROOT / "public" / "models"
OUT_DIR.mkdir(parents=True, exist_ok=True)
MODEL_DIR.mkdir(parents=True, exist_ok=True)


def reset_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def make_material(
    name: str,
    color: tuple[float, float, float, float],
    roughness: float,
    cotton_bump: bool = True,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = color
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Specular IOR Level"].default_value = 0.18
    if cotton_bump:
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 145.0
        noise.inputs["Detail"].default_value = 2.0
        noise.inputs["Roughness"].default_value = 0.58
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.075
        bump.inputs["Distance"].default_value = 0.015
        links.new(noise.outputs["Fac"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def smoothstep(edge0: float, edge1: float, value: float) -> float:
    t = max(0.0, min(1.0, (value - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def gaussian(value: float, width: float) -> float:
    return math.exp(-((value / width) ** 2))


def build_garment(
    print_front: bpy.types.Material,
    print_back: bpy.types.Material,
    fabric: bpy.types.Material,
    rib: bpy.types.Material,
) -> bpy.types.Object:
    if not SOURCE.exists():
        raise FileNotFoundError(f"Missing bundled CC0 source mesh: {SOURCE}")

    bpy.ops.wm.obj_import(filepath=str(SOURCE))
    obj = bpy.context.selected_objects[0]
    obj.name = "Relaxed cotton T-shirt"
    obj.rotation_euler = (0.0, 0.0, 0.0)
    mesh = obj.data
    mesh.name = obj.name

    source_y_min = 2.1474
    source_y_max = 6.8633
    scale = 3.56 / (source_y_max - source_y_min)
    for vertex in mesh.vertices:
        source = vertex.co.copy()
        z = (source.y - source_y_min) * scale - 1.78
        height = (z + 1.78) / 3.56
        x = source.x * scale * (1.0 + 0.105 * (1.0 - height) ** 2)
        y = -(source.z - 0.33165) * scale * 0.94
        vertex.co = (x, y, z * 1.02)

    mesh.materials.clear()
    for mat in (print_front, print_back, fabric, rib):
        mesh.materials.append(mat)
    mesh.update()
    for poly in mesh.polygons:
        centre = poly.center
        is_torso = abs(centre.x) < 1.24 and centre.z < 1.48
        is_collar = abs(centre.x) < 0.78 and centre.z > 1.35
        if is_collar:
            poly.material_index = 3
        elif is_torso and centre.y <= 0.0:
            poly.material_index = 0
        elif is_torso:
            poly.material_index = 1
        else:
            poly.material_index = 2

    pre_subdivision = obj.modifiers.new("Pre-deformation resolution", "SUBSURF")
    pre_subdivision.levels = 1
    pre_subdivision.render_levels = 1
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=pre_subdivision.name)
    mesh = obj.data

    rest_positions = [vertex.co.copy() for vertex in mesh.vertices]
    for vertex, rest in zip(mesh.vertices, rest_positions):
        x, y, z = rest
        height = (z + 1.82) / 3.64
        torso_mask = max(0.0, 1.0 - max(0.0, abs(x) - 0.90) / 0.52)
        outward = -1.0 if y < 0.0 else 0.58
        displacement = 0.0

        side_distance = abs(x)
        side_mask = gaussian(side_distance - 1.15, 0.27)
        diagonal = z - (0.58 - 0.62 * (side_distance - 1.02))
        pair_a = gaussian(diagonal + (0.035 if x > 0.0 else -0.018), 0.050)
        pair_b = gaussian(diagonal - (0.052 if x > 0.0 else 0.076), 0.062)
        displacement += (0.038 * pair_a - 0.028 * pair_b) * side_mask
        diagonal_2 = diagonal - (0.19 if x > 0.0 else 0.15)
        displacement += (
            0.024 * gaussian(diagonal_2, 0.042)
            - 0.018 * gaussian(diagonal_2 - 0.060, 0.055)
        ) * side_mask

        lower_mask = (1.0 - smoothstep(0.34, 0.64, height)) * torso_mask
        hem_folds = (
            0.040 * (gaussian(x + 0.88, 0.060) - 0.72 * gaussian(x + 0.79, 0.075))
            - 0.034 * (gaussian(x + 0.30, 0.070) - 0.75 * gaussian(x + 0.19, 0.080))
            + 0.031 * (gaussian(x - 0.34, 0.052) - 0.68 * gaussian(x - 0.43, 0.070))
            - 0.037 * (gaussian(x - 0.86, 0.078) - 0.72 * gaussian(x - 0.73, 0.085))
        )
        displacement += hem_folds * lower_mask
        vertex.co.y = y + outward * displacement

        hem_mask = 1.0 - smoothstep(0.02, 0.12, height)
        vertex.co.z = z + hem_mask * torso_mask * (
            0.020 * math.sin(2.9 * x + 0.4) + 0.009 * math.sin(6.7 * x - 0.65)
        )

    mesh.update()
    uv_layer = mesh.uv_layers.active or mesh.uv_layers.new(name="UVMap")
    for poly in mesh.polygons:
        for loop_index in poly.loop_indices:
            vertex_index = mesh.loops[loop_index].vertex_index
            x, _y, z = rest_positions[vertex_index]
            tex_u = max(0.0, min(1.0, x / 2.48 + 0.5))
            if poly.material_index == 1:
                tex_u = 1.0 - tex_u
            tex_v = max(0.0, min(1.0, (z + 1.82) / 3.64))
            uv_layer.data[loop_index].uv = (tex_u, tex_v)
        poly.use_smooth = True

    final_subdivision = obj.modifiers.new("Final cloth smoothing", "SUBSURF")
    final_subdivision.levels = 1
    final_subdivision.render_levels = 1
    solidify = obj.modifiers.new("Cotton thickness", "SOLIDIFY")
    solidify.thickness = 0.018
    solidify.offset = 0.0
    solidify.use_rim = True
    return obj


def point_at(obj: bpy.types.Object, target: Vector) -> None:
    obj.rotation_euler = (target - obj.location).to_track_quat("-Z", "Y").to_euler()


def add_studio() -> None:
    bpy.ops.mesh.primitive_plane_add(size=20, location=(0.0, 0.0, -1.94))
    floor = bpy.context.object
    floor.name = "Studio floor"
    floor.data.materials.append(make_material("Studio", (0.15, 0.14, 0.13, 1.0), 0.78, False))
    world = bpy.context.scene.world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.035, 0.03, 0.027, 1.0)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.36
    lights = (
        ("Key", (4.0, -5.0, 5.8), 950.0, 5.0),
        ("Fill", (-4.5, -2.5, 3.2), 650.0, 4.0),
        ("Rim", (2.0, 3.8, 4.6), 900.0, 3.0),
    )
    for name, location, energy, size in lights:
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy
        data.shape = "DISK"
        data.size = size
        light = bpy.data.objects.new(name, data)
        bpy.context.collection.objects.link(light)
        light.location = location
        point_at(light, Vector((0.0, 0.0, 0.1)))


def render_view(name: str, location: tuple[float, float, float], lens: float) -> None:
    camera_data = bpy.data.cameras.get("Camera") or bpy.data.cameras.new("Camera")
    camera = bpy.data.objects.get("Camera")
    if camera is None:
        camera = bpy.data.objects.new("Camera", camera_data)
        bpy.context.collection.objects.link(camera)
    camera.location = location
    camera.data.lens = lens
    point_at(camera, Vector((0.0, 0.0, 0.0)))
    bpy.context.scene.camera = camera
    bpy.context.scene.render.filepath = str(OUT_DIR / f"garment-{name}.png")
    bpy.ops.render.render(write_still=True)


def main() -> None:
    reset_scene()
    ivory = (0.83, 0.78, 0.68, 1.0)
    print_front = make_material("PrintFront", ivory, 0.72)
    print_back = make_material("PrintBack", ivory, 0.72)
    fabric = make_material("Fabric", ivory, 0.75)
    rib = make_material("Rib", (0.76, 0.70, 0.61, 1.0), 0.80)
    garment = build_garment(print_front, print_back, fabric, rib)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 720
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.look = "AgX - Medium High Contrast"
    add_studio()

    blend_path = OUT_DIR / "garment.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    bpy.ops.object.select_all(action="DESELECT")
    garment.select_set(True)
    bpy.context.view_layer.objects.active = garment
    bpy.ops.export_scene.gltf(
        filepath=str(MODEL_DIR / "tshirt.glb"),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
    )
    render_view("front", (0.0, -9.6, 0.0), 58.0)
    render_view("three-quarter", (6.1, -9.0, 2.2), 60.0)
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    print(f"Saved {blend_path}")
    print(f"Exported {MODEL_DIR / 'tshirt.glb'}")


if __name__ == "__main__":
    main()
