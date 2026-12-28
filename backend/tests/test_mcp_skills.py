"""Skills over MCP(SEP-2640)配信のテスト。"""

import hashlib

import httpx
import pytest
from mcp.client import Client
from mcp.extensions.skills.client import SkillsClientExtension

from focara.mcp.api_client import FocaraApi
from focara.mcp.server import create_server
from focara.mcp.skill_catalog import SKILLS_DIR, load_catalog

BASE = "http://focara.test"
EXPECTED = {"focara-capture", "focara-review", "focara-plan"}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def _server():
    return create_server(
        FocaraApi(BASE, transport=httpx.MockTransport(lambda r: httpx.Response(200)))
    )


def test_catalog_manifest_digests_match_files() -> None:
    catalog = load_catalog()
    assert {s.name for s in catalog.skills.values()} == EXPECTED
    for skill in catalog.skills.values():
        assert skill.uri == f"skill://{skill.name}/SKILL.md"
        assert skill.resources != "dynamic"
        for entry in skill.resources:
            path = SKILLS_DIR / entry.uri.removeprefix("skill://")
            data = path.read_bytes()
            assert entry.size == len(data)
            assert entry.digest == "sha256:" + hashlib.sha256(data).hexdigest()


@pytest.mark.anyio
async def test_skills_list_get_and_read() -> None:
    async with Client(_server(), extensions=[SkillsClientExtension()]) as client:
        assert client.protocol_version == "2026-07-28"
        # directoryRead は宣言しない(自分用配信)
        assert client.server_capabilities.extensions == {"io.modelcontextprotocol/skills": {}}
        skills_client = client.extension(SkillsClientExtension)
        listed = await skills_client.list_skills()
        assert listed.cache_scope == "private"
        assert {s.name for s in listed.skills} == EXPECTED
        for skill in listed.skills:
            got = await skills_client.get_skill(skill.uri)
            assert got.skill.uri == skill.uri
            # read_file は manifest の digest・size を検証してから返す
            file = await skills_client.read_file(got.skill, skill.uri)
            assert f"name: {skill.name}" in file.text


@pytest.mark.anyio
async def test_resources_read_skill_md() -> None:
    async with Client(_server()) as client:
        result = await client.read_resource("skill://focara-plan/SKILL.md")
    assert "name: focara-plan" in result.contents[0].text


@pytest.mark.anyio
async def test_get_unknown_skill_errors() -> None:
    async with Client(_server(), extensions=[SkillsClientExtension()]) as client:
        with pytest.raises(Exception, match="unknown skill"):
            await client.extension(SkillsClientExtension).get_skill("skill://nope/SKILL.md")
