"""Additive v3 endpoints; shipped /api and /api/v2 contracts remain unchanged."""

from fastapi import APIRouter, Header, Query
from fastapi.responses import JSONResponse, Response
import base64
from pathlib import PurePath
from typing import Literal
from pydantic import Field, StrictBool, StrictInt

from .evaluation import Evaluations
from .assignment_gradebook import AssignmentGradebook
from .schemas_v2 import BatchCreate, ReviewProgress, StrictModel, TaskCreate, Versions, V2Error, canonical


class DocumentUpload(StrictModel):
    title: str = Field(min_length=1, max_length=200)
    filename: str = Field(min_length=1, max_length=200)
    content_base64: str = Field(min_length=1, max_length=2666668)
    replaces_id: str | None = None


class DocumentState(StrictModel):
    expected_revision: StrictInt = Field(ge=1)
    archived: StrictBool


class Policy(StrictModel):
    expected_revision: StrictInt = Field(ge=0)
    retrieval_enabled: StrictBool
    audit_enabled: StrictBool


class RevisionText(StrictModel):
    text: str = Field(min_length=1, max_length=50000)
    manual: StrictBool = False


class Acknowledgment(Versions):
    note: str = Field(min_length=1, max_length=10000)


class SuiteCreate(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    assignment_id: str


class SampleAdd(StrictModel):
    task_id: str
    expected_revision: StrictInt = Field(ge=1)


class ReferenceChoice(StrictModel):
    dimension_id: str
    level_id: str


class HumanLabel(StrictModel):
    reviewer_id: str = Field(min_length=1, max_length=100)
    human_attested: StrictBool
    note: str = Field(min_length=1, max_length=10000)
    dimensions: list[ReferenceChoice] = Field(min_length=1, max_length=12)
    evidence_supported: StrictBool | None = None
    review_seconds: StrictInt | None = Field(default=None, ge=0, le=86400)


class EvidenceReview(StrictModel):
    reviewer_id: str = Field(min_length=1, max_length=100)
    human_attested: StrictBool
    supported: StrictBool
    note: str = Field(min_length=1, max_length=10000)


class GradebookSelection(StrictModel):
    task_id: str = Field(min_length=1, max_length=100)
    version: str = Field(pattern=r"^[0-9a-f]{64}$")
    reason: str = Field(min_length=1, max_length=1000)


class SubmissionRoster(StrictModel):
    expected_revision: StrictInt = Field(ge=0)
    text: str = Field(max_length=100000)


def install(app, learning, runner, provider):
    router = APIRouter(prefix="/api/v3")
    evaluations = Evaluations(learning)
    gradebook = AssignmentGradebook(learning.service)
    app.state.evaluations = evaluations

    def ensure_model():
        if not app.state.settings.api_key:
            raise V2Error("MODEL_NOT_CONFIGURED", "模型尚未配置", 503)

    @router.get("/assignments/{identifier}/gradebook")
    def list_gradebook(identifier: str, status: Literal["all", "ready", "pending", "conflict"] = "all",
                       limit: int = Query(30, ge=1, le=100), offset: int = Query(0, ge=0), q: str = Query("", max_length=200)):
        return gradebook.list(identifier, status, limit, offset, q)

    @router.post("/assignments/{identifier}/gradebook/{root_id}/selection", status_code=201)
    def select_gradebook(identifier: str, root_id: str, body: GradebookSelection):
        return gradebook.select(identifier, root_id, body.model_dump())

    @router.get("/assignments/{identifier}/gradebook/export-csv")
    def export_gradebook(identifier: str, version: str = Query(pattern=r"^[0-9a-f]{64}$")):
        data, exported, excluded = gradebook.export(identifier, version)
        return Response(data, media_type="text/csv; charset=utf-8", headers={
            "Content-Disposition": f'attachment; filename="assignment-gradebook-{identifier}.csv"', "Cache-Control": "no-store",
            "X-Exported-Count": str(exported), "X-Excluded-Count": str(excluded)})

    @router.get("/assignments/{identifier}/gradebook/{root_id}/feedback")
    def assignment_feedback(identifier: str, root_id: str, version: str = Query(pattern=r"^[0-9a-f]{64}$"), download: bool = False):
        result = gradebook.feedback(identifier, root_id, version)
        if not download:
            return JSONResponse(result, headers={"Cache-Control": "no-store"})
        return Response(result["text"].encode("utf-8-sig"), media_type="text/plain; charset=utf-8", headers={
            "Content-Disposition": f'attachment; filename="{result["filename"]}"', "Cache-Control": "no-store"})

    @router.get("/assignments/{identifier}/gradebook/feedback-zip")
    def assignment_feedback_package(identifier: str, version: str = Query(pattern=r"^[0-9a-f]{64}$")):
        data, exported, excluded = gradebook.feedback_package(identifier, version)
        return Response(data, media_type="application/zip", headers={
            "Content-Disposition": f'attachment; filename="assignment-feedback-{identifier}.zip"', "Cache-Control": "no-store",
            "X-Exported-Count": str(exported), "X-Excluded-Count": str(excluded)})

    @router.get("/assignments/{identifier}/submission-tracking")
    def submission_tracking(identifier: str, status: Literal["all", "missing", "pending", "conflict", "ready", "duplicate", "unlisted"] = "all",
                            limit: int = Query(30, ge=1, le=100), offset: int = Query(0, ge=0)):
        result = gradebook.tracking(identifier, status, limit, offset)
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @router.put("/assignments/{identifier}/submission-tracking/roster")
    def save_submission_roster(identifier: str, body: SubmissionRoster):
        result = gradebook.save_roster(identifier, body.expected_revision, body.text)
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @router.get("/assignments/{identifier}/submission-tracking/export-csv")
    def export_submission_tracking(identifier: str, version: str = Query(pattern=r"^[0-9a-f]{64}$")):
        return Response(gradebook.export_tracking(identifier, version), media_type="text/csv; charset=utf-8", headers={
            "Content-Disposition": f'attachment; filename="submission-tracking-{identifier}.csv"', "Cache-Control": "no-store"})

    @router.get("/courses/{identifier}/materials")
    def documents(identifier: str, include_archived: bool = False):
        return learning.documents(identifier, include_archived)

    @router.post("/courses/{identifier}/materials", status_code=201)
    def add_document(identifier: str, body: DocumentUpload):
        return learning.add_document(identifier, body.model_dump())

    @router.get("/materials/{identifier}")
    def document(identifier: str):
        return learning.document(identifier)

    @router.patch("/materials/{identifier}")
    def archive(identifier: str, body: DocumentState):
        return learning.archive_document(identifier, body.expected_revision, body.archived)

    @router.get("/materials/{identifier}/file")
    def original_document(identifier: str):
        with learning.store._snapshot():
            doc = learning.service.get("learning_documents", identifier)
            return Response(base64.b64decode(doc["content_base64"]), media_type="application/octet-stream", headers={
                "Content-Disposition": f'attachment; filename="material-{identifier}{PurePath(doc["filename"]).suffix.lower()}"', "Cache-Control": "no-store"})

    @router.get("/assignments/{identifier}/policy")
    def policy(identifier: str):
        return learning.policy(identifier)

    @router.put("/assignments/{identifier}/policy")
    def save_policy(identifier: str, body: Policy):
        return learning.save_policy(identifier, body.model_dump())

    @router.get("/assignments/{identifier}/review-queue")
    def queue(identifier: str):
        return learning.queue(identifier)

    @router.get("/assignments/{identifier}/metrics")
    def metrics(identifier: str):
        return learning.metrics(identifier)

    @router.get("/tasks/{identifier}/learning")
    def detail(identifier: str):
        return learning.detail(identifier)

    @router.post("/manual-submissions", status_code=201)
    def manual_submission(body: TaskCreate, idempotency_key: str | None = Header(default=None)):
        return learning.service.submit(body.model_dump(), idempotency_key, manual=True)

    @router.post("/manual-batches", status_code=201)
    def manual_batch(body: BatchCreate, idempotency_key: str | None = Header(default=None)):
        return learning.service.submit(body.model_dump(), idempotency_key, batch=True, manual=True)

    @router.post("/batches/{identifier}/manual-failures")
    def take_over_batch_failures(identifier: str):
        return learning.service.manual_batch_failures(identifier)

    @router.patch("/tasks/{identifier}/review-progress")
    def save_review_progress(identifier: str, body: ReviewProgress):
        return learning.service.review(identifier, body.model_dump(), allow_incomplete=True)

    @router.post("/tasks/{identifier}/audit-acknowledgment")
    def acknowledge(identifier: str, body: Acknowledgment):
        return learning.acknowledge(identifier, body.model_dump())

    @router.post("/tasks/{identifier}/revisions", status_code=202)
    async def revise(identifier: str, body: RevisionText, idempotency_key: str | None = Header(default=None)):
        if not body.manual:
            ensure_model()
        task = learning.revise(identifier, body.text, idempotency_key, manual=body.manual)
        if not body.manual:
            runner.schedule(task["id"])
        return task

    @router.get("/tasks/{identifier}/comparison")
    def comparison(identifier: str):
        return learning.comparison(identifier)

    @router.post("/evaluation-suites", status_code=201)
    def suite(body: SuiteCreate):
        return evaluations.create(body.model_dump())

    @router.get("/evaluation-suites")
    def suites(assignment_id: str | None = None, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)):
        return learning.service.list("evaluation_suites", limit, offset, assignment_id=assignment_id)

    @router.get("/evaluation-suites/{identifier}")
    def get_suite(identifier: str):
        return evaluations.suite(identifier)

    @router.post("/evaluation-suites/{identifier}/samples")
    def sample(identifier: str, body: SampleAdd):
        return evaluations.add_sample(identifier, body.task_id, body.expected_revision)

    @router.get("/evaluation-suites/{identifier}/samples/{task_id}/context")
    def reference_context(identifier: str, task_id: str):
        with learning.store._snapshot():
            task = evaluations._sample(identifier, task_id)
            return {k: task[k] for k in ("text", "input_version", "rubric_snapshot", "assignment_snapshot")}

    @router.post("/evaluation-suites/{identifier}/samples/{task_id}/ballots", status_code=201)
    def ballot(identifier: str, task_id: str, body: HumanLabel):
        return evaluations.label(identifier, task_id, body.model_dump())

    @router.post("/evaluation-suites/{identifier}/samples/{task_id}/adjudication", status_code=201)
    def adjudication(identifier: str, task_id: str, body: HumanLabel):
        return evaluations.label(identifier, task_id, body.model_dump(), True)

    @router.post("/evaluation-suites/{identifier}/runs", status_code=202)
    async def run(identifier: str):
        ensure_model()
        created = evaluations.prepare_run(identifier)
        evaluations.schedule(created, provider, app.state.settings, runner.semaphore)
        return created

    @router.get("/evaluation-runs/{identifier}")
    def get_run(identifier: str):
        with learning.store._snapshot():
            return learning.service.get("evaluation_runs", identifier)

    @router.get("/evaluation-runs")
    def runs(suite_id: str, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)):
        return learning.service.list("evaluation_runs", limit, offset, suite_id=suite_id)

    @router.get("/evaluation-runs/{identifier}/export")
    def export(identifier: str):
        with learning.store._snapshot():
            run = learning.service.get("evaluation_runs", identifier)
            return Response(canonical(run), media_type="application/json", headers={"Content-Disposition": f'attachment; filename="evaluation-{identifier}.json"', "Cache-Control": "no-store"})

    @router.post("/evaluation-runs/{identifier}/rows/{index}/evidence-review")
    def evidence(identifier: str, index: int, body: EvidenceReview):
        return evaluations.evidence_review(identifier, index, body.model_dump())

    app.include_router(router)
