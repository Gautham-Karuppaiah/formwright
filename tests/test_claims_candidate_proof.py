"""A picked shorter name and a tool-typed query do not prove the requested answer."""
import asyncio
import tempfile
import unittest
from tests.claims_support import BROWSER, Case, run
from tests.probe_tree_gaps import serve
from tests.test_fill import session


@unittest.skipUnless(BROWSER, 'needs a browser')
class CandidateSmoke(unittest.TestCase):
    def test_page_keeps_the_query_without_saving_it(self):
        srv = serve()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out = asyncio.run(session([
                    ('browser_navigate', {'url': f'http://127.0.0.1:{srv.server_port}/claim_candidate_proof.html'}),
                    ('browser_evaluate', {'function': "() => { const e=document.getElementById('city'); e.focus(); e.value='Bangalore'; e.dispatchEvent(new Event('input')); document.querySelector('[role=option]').click(); e.blur(); return e.value + ':' + JSON.parse(document.documentElement.dataset.claims).sent.City; }"}),
                ], tmp))
        finally:
            srv.shutdown()
        self.assertIn('Bangalore:', out[-1])


@unittest.skipUnless(BROWSER, 'needs a browser')
class CandidateProof(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run('claim_candidate_proof.html', [
            Case('City', 'Bangalore Karnataka', r'textbox "City'),
            Case('Country', 'Indiana', r'combobox "Country'),
        ])

    def test_a_tool_typed_shorter_query_is_not_a_saved_answer(self):
        g = self.got['City']
        self.assertEqual(g.state['sent']['City'], '', g.line)
        self.assertNotEqual(g.word, 'ok', g.line)

    def test_a_picked_shorter_country_does_not_prove_the_requested_country(self):
        g = self.got['Country']
        self.assertEqual(g.state['sent']['Country'], 'India', g.line)
        self.assertNotEqual(g.word, 'ok', g.line)
        self.assertIn('India', g.line)
