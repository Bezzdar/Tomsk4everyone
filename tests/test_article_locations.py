"""Location API regressions; no running database required (SQL cursor stubbed)."""
import sys
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import app as backend


class Cursor:
    def __init__(self, rows):
        self.rows = iter(rows)
        self.calls = []

    def execute(self, query, params=()):
        assert query.count('%s') == len(params), (query, params)
        self.calls.append((query, params))

    def fetchone(self):
        return next(self.rows)

    def fetchall(self):
        return next(self.rows)


class LocationsTest(unittest.TestCase):
    def test_validation(self):
        self.assertEqual(backend.article_coordinates({}), (None, None))
        self.assertEqual(backend.article_coordinates({'latitude': 0, 'longitude': 0}), (0, 0))
        for lat, lon in [(91, 20), (10, -181), ('NaN', 1), (float('inf'), 1), (True, 1), (1, None), ('', 1), ([], 1)]:
            with self.subTest(lat=lat, lon=lon), self.assertRaises(ValueError):
                backend.article_coordinates({'latitude': lat, 'longitude': lon})

    def invoke(self, view, payload, rows, *args):
        cur = Cursor(rows)
        @contextmanager
        def cursor(**kwargs):
            yield cur
        with backend.app.test_request_context(json=payload), patch.object(backend, 'cursor', cursor), patch.object(backend, 'unique_slug', return_value='place'):
            result = view(*args)
            if isinstance(result, tuple):
                response, code = result
            else:
                response, code = result, 200
        return response.get_json(), code, cur.calls

    def row(self):
        return dict(id=1, title='Место', slug='place', body='x'*220, latitude=56.47, longitude=84.95)

    def test_create_and_response(self):
        payload, code, calls = self.invoke(backend.create_article.__wrapped__,
            dict(title='Место', body='x'*220, latitude=56.47, longitude=84.95), [self.row()], 1)
        self.assertEqual(code, 201)
        self.assertEqual(payload['article']['latitude'], 56.47)
        self.assertEqual(calls[0][1][-2:], (56.47, 84.95))

    def test_invalid_coordinates_rejected_before_database(self):
        for view, args in [(backend.create_article.__wrapped__, (1,)), (backend.update_article.__wrapped__, (1, 1))]:
            _, code, calls = self.invoke(view, dict(title='Place', body='x'*220, latitude=91, longitude=0), [], *args)
            self.assertEqual(code, 400)
            self.assertEqual(calls, [])

    def test_edit_preserves_updates_and_clears(self):
        for coords, expected in [({}, (56.47,84.95)), ({'latitude': 10, 'longitude':20},(10,20)), ({'latitude':None,'longitude':None},(None,None))]:
            old = dict(author_id=1,status='draft',latitude=56.47,longitude=84.95)
            _, code, calls = self.invoke(backend.update_article.__wrapped__, dict(title='Place',body='x'*220,**coords), [old,self.row()],1,1)
            self.assertEqual(code,200)
            self.assertEqual(calls[-1][1][-3:-1],expected)

    def test_only_published_articles_are_exposed(self):
        payload, code, calls = self.invoke(backend.get_public_articles, {}, [[self.row()]])
        self.assertEqual(code,200)
        self.assertIn("WHERE a.status='published'",calls[0][0])
        self.assertEqual(payload['articles'][0]['longitude'],84.95)

if __name__ == '__main__':
    unittest.main()
