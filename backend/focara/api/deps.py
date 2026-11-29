from collections.abc import Iterator
from functools import lru_cache
from typing import Annotated

from fastapi import Depends
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from focara.ai import AIProvider, ClaudeCodeProvider
from focara.config import Config, load_config
from focara.db import create_db_engine


@lru_cache
def get_config() -> Config:
    return load_config()


@lru_cache
def get_engine() -> Engine:
    return create_db_engine(get_config().db.path)


def get_ai_provider() -> AIProvider:
    """AI ジョブの実行に使うプロバイダ。テストでは dependency_overrides で差し替える。"""
    return ClaudeCodeProvider.from_config(get_config())


def get_session(engine: Annotated[Engine, Depends(get_engine)]) -> Iterator[Session]:
    with Session(engine) as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]

ConfigDep = Annotated[Config, Depends(get_config)]
