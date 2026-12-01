import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPersonalProfile, renderManual} from './profile.mjs';
import {checkHost, compareVisibleRoute, previewDispatch, rankingInput} from './dsh.mjs';

const json = x => `${JSON.stringify(x, null, 2)}\n`;
const read = path => JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8').replace(/^\uFEFF/u, ''));
const emit = x => process.stdout.write(json(x));
try {
  const [command, inputPath, extra, ...rest] = process.argv.slice(2);
  if (!['init','manual','check','rank-input','preview','score-preview','compare'].includes(command) || !inputPath ||
      ((command === 'init' || command === 'score-preview') !== (extra !== undefined)) || rest.length) {
    throw new Error('Usage: node setup/cli.mjs <init|manual|check|rank-input|preview|score-preview|compare> <input.json|-> [new-dir for init | snapshot.json for score-preview]');
  }
  const input = read(inputPath);
  switch (command) {
    case 'init': {
      const profile = createPersonalProfile(input.profile, input.host);
      const manual = renderManual(profile);
      mkdirSync(extra, {mode:0o700}); // Deliberately fail if the target already exists.
      writeFileSync(join(extra,'profile.json'), json(profile), {flag:'wx',mode:0o600});
      writeFileSync(join(extra,'manual.md'), manual, {flag:'wx',mode:0o600});
      emit({profilePath:join(extra,'profile.json'), manualPath:join(extra,'manual.md')});
      break;
    }
    case 'manual': process.stdout.write(renderManual(input)); break;
    case 'check': emit(checkHost(input.host,input.channel,{auto:input.auto === true})); break;
    case 'rank-input': emit(rankingInput(input)); break;
    case 'preview': emit(previewDispatch(input)); break;
    case 'score-preview': {
      const {rankPersonalized} = await import('../score.mjs');
      const ranking = rankPersonalized(rankingInput(input), read(extra));
      emit({ranking, preview:previewDispatch({...input,ranking})});
      break;
    }
    case 'compare': emit(compareVisibleRoute(input.preview,input.visible)); break;
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
