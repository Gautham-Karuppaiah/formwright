"""Account branches using the Workday controls without a real site, vault or inbox."""
from contextlib import ExitStack
import os
import time
import unittest
from unittest.mock import patch

from playwright.sync_api import sync_playwright

from formwright_private import workday_entry as entry


SITE = "https://example.wd1.myworkdayjobs.com"
POSTING = SITE + "/Careers/job/Developer_R1"
RESET = SITE + "/Careers/passwordreset/test-token/"
READY = '<main data-automation-id="applyFlowMyInfoPage"><label data-automation-id="formField-country">Country<input></label></main>'
EMAIL = '<input data-automation-id="email" type="email" required>'
PASSWORD = '<input data-automation-id="password" type="password" required>'
VERIFY = '<input data-automation-id="verifyPassword" type="password" required>'
RULES = '<ul data-automation-id="passwordRulesList"><li>A minimum of 8 characters</li><li>A special character</li></ul>'


def button(automation, label):
    return f'<button data-automation-id="{automation}">{label}</button>'


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "requires local Chrome")
class AccountTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.resources = ExitStack()
        cls.addClassCleanup(cls.resources.close)
        pw = cls.resources.enter_context(sync_playwright())
        cls.browser = pw.chromium.launch(channel="chrome")
        cls.resources.callback(cls.browser.close)

    def setUp(self):
        self.context = self.browser.new_context()
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.context.route("**/*", self.route)
        self.saved = None
        self.rejected = False
        self.scenario = None
        self.find = self.mock("accounts.find", side_effect=lambda *_: self.saved)
        self.mock("accounts._profile_email", return_value="applicant@example.test")
        self.make = self.mock("accounts.generate", return_value="NewExample1!")
        self.save = self.mock("accounts.save")
        self.mail = self.mock("mail.search", side_effect=self.messages)

    def mock(self, name, **kwargs):
        patcher = patch("formwright_private.workday_entry." + name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def messages(self, query, since):
        assert 'deliveredto:"applicant@example.test"' in query
        return [(int(since) - 1, "Verification code", "Verification code: 999999"),
                (time.time(), "Your verification code", "Verification code: 123456"),
                (time.time(), "Reset your password", RESET),
                (time.time(), "Verify your account", SITE + "/Careers/activate/test-token")]

    def route(self, route):
        if route.request.url == POSTING:
            route.fulfill(content_type="text/html", body=self.document())
        elif route.request.url == RESET:
            route.fulfill(content_type="text/html", body=self.document("newPassword"))
        elif route.request.url == SITE + "/Careers/activate/test-token":
            route.fulfill(content_type="text/html", body=self.document("signin"))
        else:
            route.abort()

    def document(self, initial="posting"):
        import json
        views = {
            "posting": '<button onclick="show(\'manual\')">Apply</button>',
            "manual": '<button onclick="show(start)">Apply Manually</button>',
            "ready": READY,
            "create": RULES + '<form onsubmit="submitted(event, \'create\')">' + EMAIL + PASSWORD + VERIFY +
            '<input type="checkbox" data-automation-id="createAccountCheckbox" required>' +
            button("createAccountSubmitButton", "Create Account") + '</form>' +
            '<button data-automation-id="signInLink" onclick="show(\'signin\')">Sign In</button>',
            "signin": '<form onsubmit="submitted(event, \'signin\')">' + EMAIL + PASSWORD +
            button("signInSubmitButton", "Sign In") + '</form>' +
            '<button data-automation-id="createAccountLink" onclick="show(\'create\')">Create Account</button>' +
            '<button data-automation-id="forgotPasswordLink" onclick="show(\'forgot\')">Forgot your password?</button>',
            "email_signin": '<button data-automation-id="SignInWithEmailButton" onclick="show(\'signin\')">Sign in with email</button>',
            "forgot": '<form onsubmit="submitted(event, \'forgot\')">' + EMAIL +
            button("resetPasswordButton", "Reset Password") + '</form>',
            "newPassword": RULES + '<form onsubmit="submitted(event, \'newPassword\')">' + PASSWORD + VERIFY +
            button("resetPasswordButton", "Submit") + '</form>',
            "code": '<form onsubmit="submitted(event, \'code\')"><input autocomplete="one-time-code">' +
            '<button type="submit">Verify Code</button></form>',
        }
        return f"""<main id="view"></main>
<script>
const views = {json.dumps(views)};
const scenario = {json.dumps(self.scenario)};
const start = scenario === 'signup' || scenario === 'duplicate' ? 'create' : 'email_signin';
const progress = JSON.parse(sessionStorage.getItem('events') || '[]');
function show(screen) {{
    progress.push(screen);
    sessionStorage.setItem('events', JSON.stringify(progress));
    document.querySelector('#view').innerHTML = views[screen];
}}
function notice(kind, message) {{
    document.querySelector('#view').insertAdjacentHTML('afterbegin',
        '<div data-automation-id="' + kind + '" role="alert">' + message + '</div>');
}}
function submitted(event, screen) {{
    event.preventDefault();
    const value = name => event.target.querySelector('[data-automation-id="' + name + '"]')?.value;
    if (screen === 'create' && scenario === 'duplicate') {{
        notice('errorMessage', 'An account already exists.');
    }} else if (screen === 'create' && value('password') === value('verifyPassword')) {{
        show('code');
    }} else if (screen === 'signin' && value('password') === 'OldExample1!' &&
             (scenario === 'recovery' || scenario === 'recovery-code')) {{
        notice('errorMessage', 'Wrong email or password');
    }} else if (screen === 'signin' && scenario === 'resend' && !location.pathname.includes('activate')) {{
        document.querySelector('#view').insertAdjacentHTML('beforeend',
             '<button data-automation-id="informationalBlurbButton" onclick="this.remove()">Resend Account Verification</button>');
    }} else if (screen === 'signin' && scenario === 'signin-code') {{
        show('code');
    }} else if (screen === 'forgot' && scenario === 'recovery-code') {{
        show('code');
    }} else if (screen === 'forgot') {{
        notice('alertMessage', 'An email has been sent to you.');
    }} else if (screen === 'code' && event.target.querySelector('input').value === '123456' &&
             scenario === 'recovery-code') {{
        show('newPassword');
    }} else if (screen === 'code' && event.target.querySelector('input').value === '123456' &&
             !{str(self.rejected).lower()}) {{
        show('ready');
    }} else if (screen === 'code') {{
        notice('errorMessage', 'Code rejected.');
    }} else if (screen === 'newPassword' && value('password') === value('verifyPassword')) {{
        show('signin');
    }} else if (screen === 'signin' && ['OldExample1!', 'NewExample1!'].includes(value('password'))) {{
        show('ready');
    }}
}}
show({json.dumps(initial)});
</script>"""

    def run_entry(self, scenario, saved=True, **entry_options):
        self.scenario = scenario
        if saved:
            self.saved = {"username": "applicant@example.test", "password": "OldExample1!"}
        entry.WorkdayEntry(self.page, POSTING, "Example", timeout=3, mail_timeout=1).run(**entry_options)
        self.assertTrue(self.page.locator(entry.FIRST_QUESTION).is_visible())
        self.assertEqual(self.page.locator(entry.FIRST_QUESTION + " input").input_value(), "")
        return self.page.evaluate("JSON.parse(sessionStorage.events)")

    def test_saved_signin(self):
        self.assertEqual(self.run_entry("signin"), ["posting", "manual", "email_signin", "signin", "ready"])
        self.make.assert_not_called()
        self.save.assert_not_called()
        self.mail.assert_not_called()

    def test_visible_apply_button_allows_signin(self):
        self.assertEqual(self.run_entry("signin", require_apply=True),
                         ["posting", "manual", "email_signin", "signin", "ready"])

    def test_direct_application_does_not_pass_posting_check(self):
        self.page.unroute(POSTING)
        self.page.route(POSTING, lambda route: route.fulfill(content_type="text/html", body=READY))
        with self.assertRaisesRegex(entry.EntryError, "did not show a visible Apply button"):
            entry.WorkdayEntry(self.page, POSTING, "Example", timeout=1).run(require_apply=True)
        self.find.assert_not_called()

    def test_signup_with_consent_and_code(self):
        self.assertEqual(self.run_entry("signup", saved=False), ["posting", "manual", "create", "code", "ready"])
        self.make.assert_called_once_with({"min_length": 8, "special": True})
        self.save.assert_called_once()

    def test_signin_with_code(self):
        self.assertEqual(self.run_entry("signin-code")[-3:], ["signin", "code", "ready"])
        self.save.assert_not_called()

    def test_rejected_code_stops(self):
        self.rejected = True
        with self.assertRaisesRegex(entry.EntryError, "rejected the email verification code"):
            self.run_entry("signin-code")
        self.mail.assert_called_once()
        self.save.assert_not_called()

    def test_forgot_password_link_and_signin(self):
        self.assertEqual(self.run_entry("recovery")[-4:], ["forgot", "newPassword", "signin", "ready"])
        self.save.assert_called_once()

    def test_forgot_password_code_and_signin(self):
        self.assertEqual(self.run_entry("recovery-code")[-5:], ["forgot", "code", "newPassword", "signin", "ready"])
        self.save.assert_called_once()

    def test_existing_account_with_no_vault_login(self):
        self.assertEqual(self.run_entry("duplicate", saved=False)[-5:],
                         ["signin", "forgot", "newPassword", "signin", "ready"])
        self.save.assert_called_once()

    def test_resend_verification_link_and_retry_signin(self):
        self.assertEqual(self.run_entry("resend")[-3:], ["signin", "signin", "ready"])
        self.save.assert_not_called()


class ChallengeTests(unittest.TestCase):
    def test_password_bounds_and_character_rules(self):
        self.assertEqual(entry.password_rules(["A minimum of 8 characters", "A maximum of 30 characters",
                                               "An alphabetic character", "An uppercase character",
                                               "A lowercase character", "A numeric character", "A special character"]),
                         {"min_length": 8, "max_length": 30, "any_of": [["upper", "lower"]],
                          "upper": True, "lower": True, "digit": True, "special": True})

    def test_reset_link_matches_origin_and_is_fresh(self):
        rows = [(9, "Reset your password", RESET.replace("test-token", "old")),
                (12, "Reset your password", RESET.replace("example.wd1", "other.wd1")),
                (13, "Reset your password", RESET)]
        self.assertEqual(entry.challenge_from_mail(rows, 10, entry.origin(SITE), "reset"), RESET)

    def test_ambiguous_email_codes_stop(self):
        rows = [(11, "Verification code", "Verification code: 123456"),
                (12, "Verification code", "Verification code: 987654")]
        with self.assertRaisesRegex(entry.EntryError, "More than one"):
            entry.challenge_from_mail(rows, 10, entry.origin(SITE), "code")


if __name__ == "__main__":
    unittest.main()
