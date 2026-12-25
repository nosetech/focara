"""Skills over MCP(SEP-2640)で focara のスキルを配信する。

スキル本体は `skills/<name>/SKILL.md`(Agent Skills 形式)。manifest
(SHA-256 digest・サイズ)と frontmatter の解析は MCP Python SDK の
`SkillCatalog` に任せ、ここでは `skills/list` / `skills/get` のハンドラと
`resources/read` 用のリソース登録だけを行う。

SDK の `Skills(ディレクトリ)` 形式は `resources/directory/read` も
配信してしまうため使わない。自分用配信では directoryRead を宣言せず、
ファイルは manifest に載ったものだけを `skill://` URI で読める形にする。
`cacheScope` は SDK の既定どおり "private"。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from mcp.extensions.skills.catalog import SkillCatalog
from mcp.extensions.skills.server import Skills
from mcp.extensions.skills.types import GetSkillResult, ListSkillsResult
from mcp.server.context import ServerRequestContext
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.resources import TextResource
from mcp.shared.exceptions import MCPError
from mcp_types.jsonrpc import INVALID_PARAMS

SKILLS_DIR = Path(__file__).parent / "skills"


def load_catalog(skills_dir: Path = SKILLS_DIR) -> SkillCatalog:
    """同梱スキルを読み、manifest 付きカタログを返す。"""
    return SkillCatalog(skills_dir)


def create_skills_extension(catalog: SkillCatalog) -> Skills:
    """directoryRead を宣言しない Skills 拡張を返す。"""

    async def list_skills(ctx: ServerRequestContext[Any, Any], params: Any) -> ListSkillsResult:
        return ListSkillsResult(skills=list(catalog.skills.values()))

    async def get_skill(ctx: ServerRequestContext[Any, Any], params: Any) -> GetSkillResult:
        skill = catalog.skills.get(params.uri)
        if skill is None:
            raise MCPError(code=INVALID_PARAMS, message=f"unknown skill: {params.uri}")
        return GetSkillResult(skill=skill)

    return Skills(list_skills=list_skills, get_skill=get_skill)


def register_skill_resources(server: MCPServer, catalog: SkillCatalog) -> None:
    """manifest の全ファイルを `resources/read` で読めるよう登録する。"""
    for uri, resource in catalog.resources.items():
        content = catalog.files[uri.removeprefix("skill://")]
        if not isinstance(content, str):
            raise ValueError(f"skill file must be UTF-8 text: {uri}")
        server.add_resource(
            TextResource(
                uri=uri,
                name=resource.name,
                description=resource.description,
                mime_type=resource.mime_type,
                text=content,
            )
        )
