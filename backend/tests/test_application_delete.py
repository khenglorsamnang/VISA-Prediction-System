import asyncio
import json
from types import SimpleNamespace

from backend.app.api.visa_types import delete_application


class DeleteCollection:
    def __init__(self, matched_count):
        self.matched_count = matched_count
        self.calls = []

    async def update_one(self, query, update):
        self.calls.append((query, update))
        return SimpleNamespace(matched_count=self.matched_count)


def _delete(application_id, matched_count):
    collection = DeleteCollection(matched_count)
    database = {"visaapplications": collection}
    response = asyncio.run(
        delete_application(
            application_id,
            database,
            {"id": "admin", "role": "ADMIN"},
        )
    )
    return response, collection


def test_application_delete_is_a_single_id_scoped_soft_delete():
    response, collection = _delete("application-1", matched_count=1)

    assert response.status_code == 200
    assert json.loads(response.body) == {"message": "Application cancelled"}
    assert len(collection.calls) == 1
    query, update = collection.calls[0]
    assert query["_id"] == {"$in": ["application-1"]}
    assert query["$or"] == [
        {"deletedAt": {"$exists": False}},
        {"deletedAt": None},
    ]
    assert update["$set"]["status"] == "CANCELLED"
    assert "deletedAt" in update["$set"]
    assert "updatedAt" in update["$set"]


def test_application_delete_reports_not_found_when_no_active_record_matches():
    response, collection = _delete("application-1", matched_count=0)

    assert response.status_code == 404
    assert json.loads(response.body) == {"message": "Application not found"}
    assert len(collection.calls) == 1
