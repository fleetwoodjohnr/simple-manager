import {newsRequestSignature} from '../../../packaging/gnome-extension/studio/widgetLogic.js';

print(JSON.stringify(JSON.parse(ARGV[0]).map(newsRequestSignature)));
