"""Shared response contract for caller attribute estimates."""
from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

Quality = Literal["good", "degraded", "insufficient"]


class Attribute(BaseModel):
    prediction: str = "unknown"
    confidence: float = Field(default=0.0, ge=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def check_unknown_confidence(self) -> Attribute:
        if self.prediction == "unknown" and self.confidence != 0.0:
            raise ValueError("unknown predictions require zero confidence")
        return self


class AnalyzeResponse(BaseModel):
    contact_id: UUID
    gender: Attribute = Field(default_factory=Attribute)
    age_bracket: Attribute = Field(default_factory=Attribute)
    language: Attribute = Field(default_factory=Attribute)
    processing_ms: int = Field(default=0, ge=0)
    audio_quality: Quality = "insufficient"
