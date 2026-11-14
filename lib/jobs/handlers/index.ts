// Barrel for job handlers. Later tasks add `import './<name>';` lines here;
// each module calls registerHandler(...) at import time. worker.ts imports this file.
import './proxy';
import './detectCuts';
import './burnIn';
import './describe';
import './comment';
