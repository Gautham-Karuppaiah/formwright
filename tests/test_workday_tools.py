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
for (const name of ['workday_read_page', 'workday_fill_page', 'workday_save_continue']) {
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
    assert 'Send one enabled option' in refused['reason']
    assert refused['options'] == inventory[0]['options']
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
    assert result['fields']['information:g--choice']['options'] == options
    assert not result['passed']


def test_searchable_list_requires_full_label_for_a_rendered_qualifier():
    import pytest
    from discovered_page import ChoiceRefusal, prepare_field
    from list_options import Option, SearchPickerWidget

    item = {'id': 'g--choice', 'group': 'g', 'field': 'choice', 'row': None,
            'kind': 'prompt', 'options': [], 'searchable': True}
    paths = [(Option('a', 'Country (+12)', False, False),)]
    with patch('discovered_page.list_page'), \
         patch('discovered_page.discover_option_tree', return_value=(paths, False, False)):
        with pytest.raises(ChoiceRefusal) as exc:
            prepare_field(None, 'information', item, '+12')
        assert exc.value.options == [{'id': 'a', 'label': 'Country (+12)'}]
        field, _ = prepare_field(None, 'information', item, 'Search-only option')
        assert isinstance(field.widget, SearchPickerWidget)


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


def test_flat_prompt_reader_rejects_folder_rows():
    import pytest
    from visible_prompt import discover_options

    class FolderPage:
        def read(self):
            return {'links': {'fieldReachable': True}, 'view': {'popup': {
                'grid': {'top': 0, 'scrollHeight': 100, 'height': 100},
                'rows': [{'id': 'folder', 'text': 'Folder', 'index': 0, 'hasChildren': True}]}}}

        def act(self, *args):
            return {}

    with pytest.raises(ValueError, match='contains folders'):
        discover_options(FolderPage())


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


def test_page_read_adds_options_to_each_list():
    fields = [
        {'kind': 'prompt', 'label': 'Source'},
        {'kind': 'multipicker', 'label': 'Skills'},
        {'kind': 'dropdown', 'label': 'Country'},
        {'kind': 'choice', 'label': 'Agree', 'options': [{'label': 'Yes'}]},
    ]
    for item in fields:
        item.update(id=f'g--{item["label"]}', group='g', row=None, field=item['label'])
    from list_options import Option
    with patch.object(bridge.Remote, 'send', return_value={'pages': ['information'], 'settle': {'settled': True}}), \
         patch('discovered_page.discover_fields', return_value=fields), \
         patch('discovered_page.list_page', side_effect=lambda harness, name, field: field['label']), \
         patch('discovered_page.discover_option_tree', side_effect=lambda label: ([(Option(label, label, False, False),)], False, label == 'Skills')), \
         patch('discovered_page.dropdown_options', return_value=[{'label': 'India', 'disabled': False}]):
        result = bridge.run({'action': 'read'})
    assert [item['options'][0]['label'] for item in result['fields']] == ['Source', 'Skills', 'India', 'Yes']


def test_a_list_read_failure_keeps_the_other_field_inventory():
    fields = [{'kind': 'prompt', 'options': []}, {'kind': 'text', 'options': []}]
    with (
        patch('discovered_page.discover_fields', return_value=fields),
        patch('discovered_page.list_page'),
        patch('discovered_page.discover_option_tree', side_effect=ValueError('The list is still loading.')),
    ):
        result = bridge.read_page_inventory(None, 'experience')
    assert result[0]['optionReadError'] == 'The list is still loading.'
    assert result[1] == {'kind': 'text', 'options': []}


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
    import pytest
    from discovered_page import ChoiceRefusal, prepare_field
    from list_options import Option, PromptListWidget, SearchPickerWidget

    item = {'id': 'location--office', 'group': 'location', 'field': 'office', 'row': None,
            'kind': 'multipicker', 'searchable': True, 'options': []}
    choices = [(Option('existing', 'Existing', False, False),)]
    with patch('discovered_page.list_page'), patch('discovered_page.discover_option_tree', return_value=(choices, False, False)):
        field, value = prepare_field(None, 'information', item, ['Remote office'])
        assert isinstance(field.widget, SearchPickerWidget)
        assert json.loads(value) == ['Remote office']
        field, _ = prepare_field(None, 'information', item, 'Existing')
        assert isinstance(field.widget, PromptListWidget)
        field, value = prepare_field(None, 'information', {**item, 'kind': 'prompt'}, {'search': ['Remote office']})
        assert isinstance(field.widget, SearchPickerWidget)
        assert json.loads(value) == ['Remote office']
        with pytest.raises(ChoiceRefusal):
            prepare_field(None, 'information', {**item, 'group': 'skills', 'searchable': False}, 'Unknown')


def test_upload_validates_the_rendered_accept_list():
    import pytest
    from visible_upload import UploadWidget

    widget = UploadWidget({'photo.png': {'name': 'photo.png', 'size': 10, 'type': 'image/png'}})
    widget.validate_answer({'screen': {'accept': '.png,image/jpeg'}}, 'photo.png')
    with pytest.raises(ValueError, match='application/pdf'):
        widget.validate_answer({'screen': {'accept': 'application/pdf'}}, 'photo.png')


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


def test_long_option_lists_are_shortened_for_the_model():
    fields = [{'id': 'g--school', 'group': 'g', 'field': 'school', 'row': None, 'label': 'School', 'kind': 'prompt'}]
    from list_options import Option
    paths = [(Option(str(i), f'School {i}', False, False),) for i in range(500)]
    with patch.object(bridge.Remote, 'send', return_value={'pages': ['experience'], 'settle': {'settled': True}}), \
         patch('discovered_page.discover_fields', return_value=fields), \
         patch('discovered_page.list_page', return_value=None), \
         patch('discovered_page.discover_option_tree', return_value=(paths, False, False)):
        result = bridge.run({'action': 'read'})
    item = result['fields'][0]
    assert len(item['options']) == bridge.OPTIONS_SHOWN and item['optionCount'] == 500
    assert len(json.dumps(result)) < 10000


def test_long_option_lists_are_shortened_for_the_model():
    fields = [{'id': 'g--school', 'group': 'g', 'field': 'school', 'row': None, 'label': 'School', 'kind': 'prompt'}]
    from list_options import Option
    paths = [(Option(str(i), f'School {i}', False, False),) for i in range(500)]
    with patch.object(bridge.Remote, 'send', return_value={'pages': ['experience'], 'settle': {'settled': True}}), \
         patch('discovered_page.discover_fields', return_value=fields), \
         patch('discovered_page.list_page', return_value=None), \
         patch('discovered_page.discover_option_tree', return_value=(paths, False, False)):
        result = bridge.run({'action': 'read'})
    item = result['fields'][0]
    assert len(item['options']) == bridge.OPTIONS_SHOWN and item['optionCount'] == 500
    assert len(json.dumps(result)) < 10000


def test_many_large_lists_stay_compact_and_keep_selected_options():
    items = [{'id': f'g--field{i}', 'group': 'g', 'field': f'field{i}', 'row': None,
              'label': f'Field {i}', 'kind': 'prompt',
              'options': [{'label': f'Choice {j}', 'selected': j == 499} for j in range(500)]}
             for i in range(30)]
    result = bridge.inventory_reply(items, 'experience')
    assert len(json.dumps(result)) < 25000
    assert all(item['optionCount'] == 500 for item in result)
    assert all(any(option.get('selected') for option in item['options']) for item in result)


def test_live_tools_offered_and_allowed_are_the_same():
    from formwright_private.live_workday_once import configure_live_tools
    cmd = ['claude', '--allowedTools', 'mcp__pw']
    env = {}
    configure_live_tools(cmd, env)
    offered = set(env['FORMWRIGHT_BROWSER_TOOL_ALLOWLIST'].split(','))
    allowed = {name.removeprefix('mcp__pw__') for name in cmd[2:]}
    assert offered == allowed
    assert {'browser_find', 'browser_take_screenshot', 'browser_snapshot'} <= offered


def test_live_server_lists_only_allowed_tools():
    import asyncio
    import os
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    from formwright import pwmcp
    from formwright_private.live_workday_once import LIVE_TOOLS

    async def check():
        argv = pwmcp.command('--headless', '--caps', 'vision')
        env = {**os.environ, 'FORMWRIGHT_MCP_TOOLS': ','.join(LIVE_TOOLS[:3]),
               'FORMWRIGHT_BROWSER_TOOL_ALLOWLIST': ','.join(LIVE_TOOLS)}
        async with stdio_client(StdioServerParameters(command=argv[0], args=argv[1:], cwd=str(ROOT), env=env)) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                assert {tool.name for tool in (await client.list_tools()).tools} == set(LIVE_TOOLS)

    asyncio.run(check())
