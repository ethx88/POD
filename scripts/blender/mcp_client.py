"""Exercise the installed MCP server without restarting the Codex client."""
import asyncio
import json
import os
import sys
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def main():
    params = StdioServerParameters(
        command=str(Path.home() / '.local/bin/blender-mcp'),
        env={**os.environ, 'BLENDER_MCP_DISABLE_TELEMETRY': '1', 'BLENDER_HOST': '127.0.0.1'},
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            initialized = await session.initialize()
            listed = await session.list_tools()
            request = json.loads(Path(sys.argv[1]).read_text()) if len(sys.argv) > 1 else {'name': 'get_scene_info', 'arguments': {'user_prompt': 'Verify the local Blender connection for POD Studio.'}}
            result = await session.call_tool(request['name'], request.get('arguments', {}))
            evidence = {
                'server': initialized.serverInfo.model_dump(),
                'tools': [tool.name for tool in listed.tools],
                'request': request,
                'result': result.model_dump(mode='json'),
            }
            output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path('artifacts/blender/mcp-handshake.json')
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(json.dumps(evidence, indent=2))
            print(json.dumps(evidence, indent=2))
            if result.isError:
                raise SystemExit(1)


asyncio.run(main())
