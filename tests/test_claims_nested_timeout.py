"""A deadline inside a picker must preserve the parent and child moves and the open dialog."""
import asyncio
import os
import tempfile
import unittest
from tests.probe_tree_gaps import serve
from tests.test_fill import session


@unittest.skipUnless(os.environ.get('FORMWRIGHT_BROWSER_TESTS') == '1', 'needs browser')
class NestedTimeout(unittest.TestCase):
    def call(self, calls, env=None):
        srv = serve()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                return asyncio.run(session([
                    ('browser_navigate', {'url': f'http://127.0.0.1:{srv.server_port}/claim_nested_timeout.html'}),
                    *calls,
                ], tmp, env))
        finally:
            srv.shutdown()

    def test_page_smoke(self):
        out = self.call([
            ('browser_evaluate', {'function': "() => { document.querySelector('button').click(); return document.activeElement.id + ':' + document.querySelector('[role=dialog]').getAttribute('aria-label'); }"}),
        ])
        self.assertIn('search:School picker', out[-1])

    def test_timeout_keeps_parent_child_and_opened_dialog(self):
        out = self.call([
            ('browser_evaluate', {'function': "() => document.addEventListener('input', e => { if (e.target.id !== 'search' || window.stalled) return; window.stalled = true; const end = Date.now() + 7000; while (Date.now() < end) {} })"}),
            ('formwright_fill', {'fields': [{'target': 'School', 'name': 'School', 'value': 'Northfield'}]}),
        ], {'FORMWRIGHT_FILL_FIELD_MS': '6500'})
        reply = out[-1]
        print(reply)
        self.assertRegex(reply, r'TIMEOUT|time budget exhausted')
        self.assertIn('opening it drew', reply)
        self.assertIn('School picker', reply)
        self.assertIn('opened its list', reply)
        self.assertIn('Search schools', reply)
