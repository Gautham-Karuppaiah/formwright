"""Contract checks for the Workday tool bridge without a browser or model."""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
FILL = ROOT / 'docs/workday/local/fill'
sys.path.insert(0, str(FILL))
spec = importlib.util.spec_from_file_location('formwright_bridge', FILL / 'formwright_bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def test_tool_schemas():
    from formwright import pwmcp
    node, _, pkg = pwmcp.command()[:3]
    script = """
const {z} = require(process.argv[1] + '/lib/utilsBundle');
const tools = require('./formwright/pwmcp/workday').workdayTools(z, t => t);
for (const name of ['workday_read_page', 'workday_fill_page', 'workday_save_continue', 'workday_back', 'workday_remove_row']) {
  if (!tools[name] || tools[name].schema.name !== name) throw Error(name);
}
if (!tools.workday_fill_page.schema.inputSchema.safeParse({answers:{name:'value'}}).success) throw Error('valid answers');
if (!tools.workday_fill_page.schema.inputSchema.safeParse({answers:{},openRowSections:['A rendered heading']}).success) throw Error('valid heading');
if (tools.workday_fill_page.schema.inputSchema.safeParse({}).success) throw Error('missing answers');
if (tools.workday_read_page.schema.type !== 'readOnly') throw Error('read type');
"""
    subprocess.run([node, '-e', script, pkg], cwd=ROOT, check=True)


def test_save_reports_workday_errors_and_does_not_claim_progress():
    replies = iter([{'pages':['information'], 'settle':{'settled':True}}, {'ok':True},
                    {'pages':['information'], 'errors':[{'field':'Phone', 'text':'Required'}]}])
    with patch.object(bridge.Remote, 'send', side_effect=lambda *a, **k: next(replies)):
        result = bridge.run({'action':'save'})
    assert result['saved'] is False
    assert result['errors'] == [{'field':'Phone', 'text':'Required'}]


def test_fill_reports_invalid_and_missing_fields():
    inventory = [{'id': 'g--known', 'group': 'g', 'field': 'known', 'row': None,
                  'label': 'Known*', 'kind': 'choice', 'options': [{'label': 'A'}, {'label': 'B'}]}]
    with patch.object(bridge.Remote, 'send', return_value={'pages': ['information'], 'settle': {'settled': True}}), \
         patch('discovered_page.discover_fields', return_value=inventory), \
         patch('discovered_page.prepare_field', side_effect=TypeError("'NoneType' object is not subscriptable")), \
         patch.object(bridge, 'page_fill', return_value={'passed': True, 'fields': {}}):
        result = bridge.run({'action': 'fill', 'answers': {'Known': 'bad', 'missing': 'x'}})
    refused = result['fields']['information:g--known']
    assert refused['status'] == 'refused'
    assert 'Send one of the options listed' in refused['reason']
    assert set(refused['options']) == {'A', 'B'}
    assert result['fields']['missing']['status'] == 'gave up'
    assert not result['passed']


def test_refusal_preserves_discovered_options():
    from discovered_page import ChoiceRefusal
    inventory = [{'id': 'g--choice', 'group': 'g', 'field': 'choice', 'row': None,
                  'label': 'Choice', 'kind': 'prompt', 'options': []}]
    options = [{'id': 'a', 'label': 'Available'}]
    with patch.object(bridge.Remote, 'send', return_value={'pages': ['information'], 'settle': {'settled': True}}), \
         patch('discovered_page.discover_fields', return_value=inventory), \
         patch('discovered_page.prepare_field', side_effect=ChoiceRefusal('Choose an option.', options)), \
         patch.object(bridge, 'page_fill', return_value={'passed': True, 'fields': {}}):
        result = bridge.run({'action': 'fill', 'answers': {'Choice': 'missing'}})
    assert result['fields']['information:g--choice']['options'] == ['Available']
    assert not result['passed']


def test_list_answers_in_words_search_or_walk_by_capability():
    import pytest
    from discovered_page import ChoiceRefusal, prepare_field
    from list_options import ListRefusal, Option, PromptListWidget, SearchPickerWidget

    item = {'id': 'g--choice', 'group': 'g', 'field': 'choice', 'row': None,
            'kind': 'prompt', 'options': [], 'searchable': True}
    with patch('discovered_page.list_page'), patch('discovered_page.resolve_paths') as walk:
        field, value = prepare_field(None, 'information', item, 'University of Somewhere, Far Campus')
        assert isinstance(field.widget, SearchPickerWidget)
        assert json.loads(value) == ['University of Somewhere, Far Campus']
        walk.assert_not_called()
    path = (Option('f', 'Boards', True, False), Option('x', 'Site', False, False))
    with patch('discovered_page.list_page'), patch('discovered_page.allows_several', return_value=False), \
         patch('discovered_page.resolve_paths', return_value=[path]) as walk:
        field, _ = prepare_field(None, 'information', item, ['Boards', 'Site'])
        assert isinstance(field.widget, PromptListWidget) and field.widget.ids == ('x',)
        walk.assert_called_once()
    with patch('discovered_page.list_page'), patch('discovered_page.allows_several', return_value=False), \
         patch('discovered_page.resolve_paths', side_effect=ListRefusal('not here', ['Close one'])):
        field, _ = prepare_field(None, 'information', {**item, 'searchable': False}, 'Elsewhere')
        assert isinstance(field.widget, SearchPickerWidget)
        with pytest.raises(ChoiceRefusal) as exc:
            prepare_field(None, 'information', {**item, 'searchable': False}, ['Boards', 'Elsewhere'])
        assert exc.value.options == [{'label': 'Close one'}]


def test_dropdown_rejects_missing_and_disabled_options():
    import pytest
    from visible_dropdown import VisibleWidget
    widget = VisibleWidget((('Available', 'Available', False), ('Disabled', 'Disabled', True)))
    widget.validate_answer({}, 'Available')
    with pytest.raises(ValueError, match='missing'):
        widget.validate_answer({}, 'Unknown')
    with pytest.raises(ValueError, match='disabled'):
        widget.validate_answer({}, 'Disabled')


def test_non_workday_page_is_rejected():
    from formwright import pwmcp
    node = pwmcp.command()[0]
    script = """
const {run} = require('./formwright/pwmcp/workday');
run({url: () => 'https://example.com/'}, {action:'read'}).then(
  result => { if (!result.error?.includes('Open the Workday application')) throw Error(JSON.stringify(result)); });
"""
    subprocess.run([node, '-e', script], cwd=ROOT, check=True)


def test_human_labels_and_common_date_formats():
    import pytest
    from discovered_page import label_key, normalize_date
    assert label_key('Given Name(s)*') == label_key('Given Name(s)')
    for value in ('01/2026', '2026-01', 'Jan 2026', 'January 2026'):
        assert normalize_date(value) == '2026-01'
    assert normalize_date('01/31/2026') == '2026-01-31'
    with pytest.raises(ValueError, match='Send a date'):
        normalize_date('tomorrow')


def test_option_tree_reads_nested_folders_without_selecting():
    from list_options import discover_option_tree, match_path

    class Page:
        tree = {(): [('f', 'Folder', True), ('a', 'Alpha', False)],
                ('f',): [('g', 'Nested', True), ('c', 'Gamma', False)], ('f', 'g'): [('b', 'Beta', False)]}
        def __init__(self):
            self.path = ()
            self.open = False
            self.selected = 'Existing'
        def read(self, *, preflight=False):
            rows = [{'id': i, 'text': label, 'hasChildren': folder, 'index': n, 'reachable': True}
                    for n, (i, label, folder) in enumerate(self.tree[self.path])]
            popup = {'rows': rows, 'canGoBack': bool(self.path),
                     'header': {'f': 'Folder', 'g': 'Nested'}.get(self.path[-1]) if self.path else None,
                     'grid': {'top': 0, 'scrollHeight': 100, 'height': 100}} if self.open else None
            return {'links': {'fieldReachable': True}, 'targets': [{'label': 'icon', 'reachable': True}],
                    'view': {'popup': popup, 'selectedIds': [self.selected]}}
        def act(self, move, receiver=None):
            if move == 'link:reach-restored': pass
            elif move == 'click:icon': self.open = True
            elif move == 'key:Escape': self.open, self.path = False, ()
            elif move == 'click:back': self.path = ()
            elif move.startswith('click:row:'):
                row = next(row for row in self.tree[self.path] if row[0] == move[10:])
                assert row[2], 'discovery must not select a leaf'
                self.path += (row[0],)
            else: raise AssertionError(move)
            return {}

    page = Page()
    paths, folders, multiple = discover_option_tree(page)
    assert not multiple
    assert folders
    assert [[row.label for row in path] for path in paths] == [
        ['Folder', 'Nested', 'Beta'], ['Folder', 'Gamma'], ['Alpha']]
    assert match_path(paths, 'bEtA') == paths[0]
    assert match_path(paths, ['Folder', 'Nested', 'Beta']) == paths[0]
    assert page.selected == 'Existing' and not page.open


def test_prompt_option_ambiguity_uses_ids_or_paths():
    import pytest
    from list_options import Option, match_path

    first = (Option('north', 'North', True, False), Option('n', 'Office', False, False))
    second = (Option('south', 'South', True, False), Option('s', 'Office', False, False))
    with pytest.raises(ValueError, match='full folder path'):
        match_path([first, second], 'Office')
    assert match_path([first, second], 's') == second
    assert match_path([first, second], ['North', 'Office']) == first
    assert match_path([first, (second[0], first[1])], 'Office') == first


def test_page_read_opens_no_lists_and_sends_only_answer_facts():
    fields = [
        {'kind': 'prompt', 'label': 'Source', 'options': [], 'value': [], 'markers': [{'tag': 'input'}]},
        {'kind': 'dropdown', 'label': 'Country', 'options': [], 'value': 'India', 'markers': [{'tag': 'button'}]},
        {'kind': 'choice', 'label': 'Agree', 'options': [{'label': 'Yes'}], 'markers': [{'tag': 'input'}]},
    ]
    for item in fields:
        item.update(id=f'g--{item["label"]}', group='g', row=None, field=item['label'], searchable=False)
    with patch.object(bridge.Remote, 'send', return_value={'pages': ['information'], 'settle': {'settled': True}}), \
         patch('discovered_page.discover_fields', return_value=fields), \
         patch('discovered_page.list_page', side_effect=AssertionError('a page read opened a list')), \
         patch('discovered_page.dropdown_options', side_effect=AssertionError('a page read opened a list')):
        result = bridge.run({'action': 'read'})
    assert [set(item) for item in result['fields']] == [
        {'id', 'label', 'kind', 'answerId'}, {'id', 'label', 'kind', 'value', 'answerId'},
        {'id', 'label', 'kind', 'options', 'answerId'}]


def test_workday_path_has_no_replay_assumptions():
    fills = (
        'browser_commands.js', 'visible.js', 'formwright_bridge.py', 'discovery.py',
        'discovered_page.py', 'list_options.py', 'page_fill.py', 'loop.py', 'widget.py',
        'browser_cleanup.py', 'visible_checkbox.py', 'visible_choice.py', 'visible_date.py',
        'visible_dropdown.py', 'visible_multiline.py', 'visible_multiselect.py',
        'visible_text.py', 'visible_upload.py', 'upload_rules.py',
    )
    rules = ('checkbox', 'choice', 'date', 'dropdown', 'multiselect', 'text')
    paths = ['formwright/pwmcp/workday.js', *(str(FILL / name) for name in fills),
             *(str(FILL.parent / 'rules' / f'{name}_rules.py') for name in rules)]
    prohibited = (
        r'\b(genpact|paypal|localhost|link:live-anchor|check_viewport)\b|127\.0\.0\.1',
        r'(fixtures/|source_catalog|MultiPickerPage|resume\.pdf|wrong\.pdf|FORMWRIGHT_\w*TEST|after_dispatch|withTimeScale\(0)',
        r'\b(1280|1896|720|940|[a-f0-9]{32})\b|setViewportSize|--window-size',
        r'(source--source|skills--skills|primaryQuestionnaire--|--currentlyWorkHere|Phone Device Type)',
        r'\b(Job Boards|LinkedIn|India \(\+91\)|Work Experience|Languages)\b',
        r'''\[['"](?:skills|workExperience|education|language)['"]\]|['"](?:skills|workExperience)['"]\s*[:=]''',
    )
    result = subprocess.run(
        ['rg', '--no-ignore', '-n', '-i', *[arg for pattern in prohibited for arg in ('-e', pattern)], *paths],
        cwd=ROOT, text=True, capture_output=True,
    )
    assert result.returncode == 1, result.stdout + result.stderr


def test_prompt_uses_search_capability_instead_of_group_name():
    from discovered_page import prepare_field
    from list_options import Option, PromptListWidget, SearchPickerWidget

    item = {'id': 'location--office', 'group': 'location', 'field': 'office', 'row': None,
            'kind': 'multipicker', 'searchable': True, 'options': []}
    with patch('discovered_page.list_page'), \
         patch('discovered_page.resolve_paths', return_value=[(Option('u', 'Unknown', False, False),)]):
        field, value = prepare_field(None, 'information', item, ['Remote office', 'Existing'])
        assert isinstance(field.widget, SearchPickerWidget)
        assert json.loads(value) == ['Remote office', 'Existing']
        field, value = prepare_field(None, 'information', {**item, 'kind': 'prompt'}, {'search': ['Remote office']})
        assert isinstance(field.widget, SearchPickerWidget) and json.loads(value) == ['Remote office']
        field, _ = prepare_field(None, 'information', {**item, 'group': 'skills', 'searchable': False}, 'Unknown')
        assert isinstance(field.widget, PromptListWidget)


def test_upload_validates_the_rendered_accept_list():
    import pytest
    from visible_upload import UploadWidget

    widget = UploadWidget({'photo.png': {'name': 'photo.png', 'size': 10, 'type': 'image/png'}})
    widget.validate_answer({'screen': {'accept': '.png,image/jpeg'}}, 'photo.png')
    with pytest.raises(ValueError, match='application/pdf'):
        widget.validate_answer({'screen': {'accept': 'application/pdf'}}, 'photo.png')


def test_upload_counts_only_the_file_this_tool_placed():
    from loop import first_move
    from visible_upload import UploadWidget

    widget = UploadWidget({'cv.pdf': {'name': 'cv.pdf', 'size': 10, 'type': 'application/pdf'}})
    def snap(*files):
        rows = [{'name': n, 'status': s, 'ours': o} for n, s, o in files]
        return {'view': {'control': {'disabled': False}, 'files': rows, 'fieldReachable': True},
                'screen': {'files': rows}, 'targets': [{'label': f'remove:{n}', 'reachable': True} for n, _, _ in files]}
    older = snap(('cv.pdf', 'finished', False))
    state = widget.read_state(older)
    assert not widget.done(state, 'cv.pdf')
    assert first_move(widget, state, older, 'cv.pdf', set()).move == 'click:remove:cv.pdf'
    mine = snap(('cv.pdf', 'finished', True))
    assert widget.done(widget.read_state(mine), 'cv.pdf') and widget.visible_done(widget.read_state(mine), mine)
    both = snap(('cv.pdf', 'finished', True), ('cv old.pdf', 'finished', False))
    assert first_move(widget, widget.read_state(both), both, 'cv.pdf', set()).move == 'click:remove:cv old.pdf'
    empty = snap()
    assert first_move(widget, widget.read_state(empty), empty, 'cv.pdf', set()).move == 'file:cv.pdf'


def test_single_file_path_can_be_a_string_or_single_item_list(tmp_path):
    from discovered_page import prepare_field
    import pytest

    pdf = tmp_path / 'document.pdf'
    pdf.write_bytes(b'%PDF-1.4\n')
    item = {'group': 'documents', 'field': 'attachment', 'row': None, 'kind': 'upload'}
    for value in (str(pdf), [str(pdf)]):
        field, answer = prepare_field(None, 'experience', item, value)
        assert answer == pdf.name
        assert field.widget.options[answer]['data'] == pdf.read_bytes()
    with pytest.raises(TypeError):
        prepare_field(None, 'experience', item, [str(pdf), str(pdf)])


def test_refusal_shows_at_most_ten_closest_labels():
    labels = [f'School {i}' for i in range(500)] + ['Indian Institute of Technology Madras']
    shown = bridge.options_reply([{'label': label} for label in labels], 'IIT Madras')['options']
    assert len(shown) == 10 and shown[0] == 'Indian Institute of Technology Madras'


def test_answers_in_words_match_one_label_or_none():
    from answer_match import pick
    labels = ['Yes', 'No', "Bachelor's Degree", 'Master of Science', 'India (+91)', 'Software Engineering',
              'Engineering Management']
    assert pick(labels, 'yes') == 'Yes'
    assert pick(labels, 'Bachelors') == "Bachelor's Degree"
    assert pick(labels, 'India') == 'India (+91)'
    assert pick(labels, 'Engineering') is None
    assert pick(labels, 'Doctorate') is None


def test_workday_tools_offered_and_allowed_are_the_same():
    from formwright_private import workday_prompt
    seen = {}

    def fake_cmd(task, model, mcp_args, budget, pw=None):
        seen.update(pw['env'])
        return ['claude', '--allowedTools', 'mcp__pw']
    with patch.object(workday_prompt.plain, '_cmd', side_effect=fake_cmd):
        cmd = workday_prompt.workday_command('task', [], 1.0, {'PYTHONPATH': '.'})
    offered = set(seen['FORMWRIGHT_BROWSER_TOOL_ALLOWLIST'].split(','))
    allowed = {name.removeprefix('mcp__pw__') for name in cmd[2:]}
    assert offered == allowed == set(workday_prompt.WORKDAY_TOOLS)
    assert {'workday_back', 'workday_remove_row'} <= set(seen['FORMWRIGHT_MCP_TOOLS'].split(','))
    assert 'join(WORKDAY_MCP_TOOLS)' in (ROOT / 'formwright_private/plain.py').read_text()
    assert {'browser_find', 'browser_take_screenshot', 'browser_snapshot'} <= offered


def test_worker_prompt_calls_readiness_and_respects_dry_run():
    from formwright_private import workday_prompt
    with patch.object(workday_prompt, '_real_files', return_value='supported facts'):
        dry = workday_prompt.build_prompt('https://workday.test/review', 'resume.pdf', 'resume text',
                                          worker=True, dry_run=True)
        live = workday_prompt.build_prompt('https://workday.test/review', 'resume.pdf', 'resume text',
                                           worker=True, dry_run=False)
        public = workday_prompt.build_prompt('https://workday.test/review', 'resume.pdf', 'resume text')
    assert 'mcp__applicant__ready_to_send' in dry
    assert 'ends it unsent without waiting' in dry and 'must not click Submit' in dry
    assert 'If the tool says Send it' in live
    assert 'mcp__applicant__ready_to_send' not in public
    assert 'do not click the final Submit or Apply button' in public


def test_live_server_lists_only_allowed_tools():
    import asyncio
    import os
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    from formwright import pwmcp
    from formwright_private.workday_prompt import WORKDAY_TOOLS as LIVE_TOOLS

    async def check():
        argv = pwmcp.command('--headless', '--caps', 'vision')
        env = {**os.environ, 'FORMWRIGHT_MCP_TOOLS': ','.join(name for name in LIVE_TOOLS if name.startswith('workday_')),
               'FORMWRIGHT_BROWSER_TOOL_ALLOWLIST': ','.join(LIVE_TOOLS)}
        async with stdio_client(StdioServerParameters(command=argv[0], args=argv[1:], cwd=str(ROOT), env=env)) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                assert {tool.name for tool in (await client.list_tools()).tools} == set(LIVE_TOOLS)

    asyncio.run(check())


def test_empty_sections_back_and_search_response_through_tool_layer():
    import importlib
    driver = Path(importlib.import_module('patchright').__file__).parent / 'driver'
    subprocess.run([str(driver / 'node'), str(ROOT / 'tests/workday_gaps_check.js'), str(driver / 'package')],
                   cwd=ROOT, check=True, timeout=60)
