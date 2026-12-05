import { createApp } from './app.ts';
import { pairedArms } from './voice/calls.ts';

const port = Number(process.env.PORT || 3000);
// The REH-21 student-led coach is an opt-in preview. Only a deployment that sets this variable can serve it.
const preview = process.env.REHEARSE_PREVIEW_ARMS === 'paired';
createApp(preview ? { assignArm: pairedArms() } : {}).listen(port, '0.0.0.0', () => {
  console.log(`Rehearse listening on port ${port}` + (preview ? ' with the paired REH-21 preview' : ''));
});
