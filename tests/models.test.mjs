import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

for (const kind of ['tshirt', 'sweatshirt', 'hoodie', 'mug', 'tote']) {
  test(`${kind} legacy authoring GLB retains printable geometry (not bundled)`, () => {
    const file = fs.readFileSync(new URL(`../public/models/${kind}.glb`, import.meta.url));
    assert.equal(file.readUInt32LE(0), 0x46546c67, 'GLB magic');
    assert.equal(file.readUInt32LE(4), 2, 'glTF 2');
    assert.equal(file.readUInt32LE(8), file.length, 'file is not truncated');
    const jsonLength = file.readUInt32LE(12);
    const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString('utf8'));
    const names = new Set(gltf.materials.map(material => material.name));
    for (const role of ['PrintFront', 'PrintBack', 'Fabric']) assert.ok(names.has(role), `missing ${role}`);
    for (const role of ['PrintFront', 'PrintBack']) {
      const materialIndex = gltf.materials.findIndex(material => material.name === role);
      const primitives = gltf.meshes.flatMap(mesh => mesh.primitives).filter(primitive => primitive.material === materialIndex);
      assert.ok(primitives.length, `${role} has actual geometry`);
      for (const primitive of primitives) {
        const position = gltf.accessors[primitive.attributes.POSITION];
        const uv = gltf.accessors[primitive.attributes.TEXCOORD_0];
        const normal = gltf.accessors[primitive.attributes.NORMAL];
        assert.ok(position.count > 20, 'print is attached to a subdivided surface');
        assert.equal(uv.count, position.count, 'all printable vertices have UVs');
        assert.equal(normal.count, position.count, 'all printable vertices receive physical lighting');
        assert.ok(position.min.every(Number.isFinite) && position.max.every(Number.isFinite));
      }
    }
    assert.ok(!gltf.buffers.some(buffer => buffer.uri), 'geometry must be bundled for offline desktop use');
  });
}
