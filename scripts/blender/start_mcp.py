"""Enable the local Blender MCP addon with telemetry disabled."""
import bpy
import addon_utils

addon_utils.enable('blender_mcp', default_set=True, persistent=True)
prefs = bpy.context.preferences.addons['blender_mcp'].preferences
prefs.telemetry_consent = False
bpy.ops.wm.save_userpref()
bpy.context.scene.blendermcp_port = 9876
bpy.ops.blendermcp.start_server()
print('POD Studio: Blender MCP is ready on localhost:9876; telemetry disabled')
