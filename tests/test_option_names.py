"""An option's matching name and its full row text have distinct purposes."""
import json
import subprocess
import unittest


class OptionNames(unittest.TestCase):
    def names(self, text, attrs=None):
        script = "const D=require('./formwright/pwmcp/page').defs({});" + (
            "const attrs=" + json.dumps(attrs or {}) + "; const e={tagName:'DIV',innerText:" + json.dumps(text) +
            ",getAttribute:k=>attrs[k]||null}; console.log(JSON.stringify({name:(D.optionName|| (x=>D.clean(x.innerText)))(e),text:(D.optionText|| (x=>D.clean(x.innerText)))(e)}));"
        )
        return json.loads(subprocess.run(['node', '-e', script], capture_output=True, text=True, encoding="utf-8", check=True).stdout)

    def test_first_line_is_the_name_and_reply_retains_details(self):
        self.assertEqual(self.names('Naukri\nJob Board'), {'name': 'Naukri', 'text': 'Naukri Job Board'})

    def test_explicit_accessible_name_wins_over_the_first_line(self):
        got = self.names('Search result\nJob Board', {'aria-label': 'Naukri'})
        self.assertEqual(got['name'], 'Naukri')
        self.assertEqual(got['text'], 'Search result Job Board')

    def test_open_level_marker_is_not_a_name(self):
        self.assertEqual(self.names('Job Board ›')['name'], 'Job Board')
