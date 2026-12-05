"""Sculpt the seated IMP0 Gazer. Run with Blender in background mode."""
import bpy
import json
from pathlib import Path
from mathutils import Vector

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)


def oval(center, scale):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=20, location=center)
    obj = bpy.context.object
    obj.scale = scale
    return obj


def capsule(a, b, width, depth):
    start, end = Vector(a), Vector(b)
    delta = end - start
    obj = oval((start + end) / 2, (width, depth, delta.length / 2 + width * .72))
    obj.rotation_euler = delta.to_track_quat('Z', 'Y').to_euler()
    return obj


def sculpt(parts):
    bpy.ops.object.select_all(action="DESELECT")
    for part in parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    obj = bpy.context.object
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.data.remesh_voxel_size = .027
    bpy.ops.object.voxel_remesh()
    smooth = obj.modifiers.new("Soft clay", "SMOOTH")
    smooth.factor = .85
    smooth.iterations = 9
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    reduce = obj.modifiers.new("Runtime mesh", "DECIMATE")
    reduce.ratio = .23
    bpy.ops.object.modifier_apply(modifier=reduce.name)
    mesh = obj.data
    mesh.calc_loop_triangles()
    def coords(v):
        return [round(v.x, 5), round(v.z, 5), round(-v.y, 5)]
    return dict(
        positions=[x for vert in mesh.vertices for x in coords(vert.co)],
        normals=[x for vert in mesh.vertices for x in coords(vert.normal)],
        indices=[i for tri in mesh.loop_triangles for i in tri.vertices],
    )


# Blender Z is vertical and -Y is forward. The ledge ends at forward .34.
# A single continuous mantle widens from the collar across the seated lap.
from math import sin, cos, tau
rings = [(.04,.94,.54,-.08), (.14,1.01,.72,-.14), (.34,.96,.73,-.14),
         (.65,.81,.60,-.09), (1.05,.65,.47,.01), (1.32,.55,.39,.04),
         (1.49,.38,.30,.03), (1.62,.22,.21,.01)]
vertices, faces = [], []
count = 64
for row,(height,width,depth,center) in enumerate(rings):
    for i in range(count):
        angle = tau*i/count
        front = max(0., -sin(angle))
        fold = 1 + .035*cos(5*angle)/(row+1)
        vertices.append((width*cos(angle)*fold,center+depth*sin(angle)*fold,
                         height - .32*front**3/(row+1)))
        if row:
            j = row*count+i
            k = row*count+(i+1)%count
            faces.append((j-count,k-count,k,j))
faces.extend([tuple(reversed(range(count))), tuple(range(len(vertices)-count,len(vertices)))])
mesh = bpy.data.meshes.new("Draped mantle")
mesh.from_pydata(vertices, [], faces)
mantle = bpy.data.objects.new("Mantle", mesh)
bpy.context.collection.objects.link(mantle)
robe = [mantle]
warm = [oval((0,-.07,2.03),(.53,.51,.59)), oval((-.47,-.04,1.99),(.11,.11,.14))]
for side in (-1,1):
    x = side * .39
    y = -.63 - .04*side
    robe.append(capsule((x,y,.25),(x,y-.08,-.43+.06*side),.245,.21))
    warm.append(oval((x,y-.17,-.49+.06*side),(.247,.30,.21)))

output = {"robe": sculpt(robe), "warm": sculpt(warm)}
Path("src/gazerMesh.json").write_text(json.dumps(output, separators=(",", ":")) + "\n")
