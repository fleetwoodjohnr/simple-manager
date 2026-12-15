// Prints the extension's chrome defaults so tests/test_config.py can compare
// them with desktop_studio/config.py.
import {CHROME_DEFAULTS} from '../../../packaging/gnome-extension/studio/chromeLogic.js';

print(JSON.stringify(CHROME_DEFAULTS));
