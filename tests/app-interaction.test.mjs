import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app-harness.mjs';

describe('table editor and aim dialog', () => {
  it('pockets the demo target on route one with the untouched 3 m/s center strike', async () => {
    const app = await createApp();
    app.run('loadDemo(); runSimulation(calculatedRoutes[0])');
    assert.equal(app.run('cueSpeed === 3 && cueFaceHitX === .5 && cueFaceHitY === .5'), true);
    app.advance(8000);
    assert.equal(app.run('simResult?.success'), true);
  });

  it('restores a calculated demo, selection and redo history until the next edit', async () => {
    const { run, element } = await createApp();
    run('loadDemo()');
    assert.ok(run('calculatedRoutes.length') >= 2);
    run('chooseRoute(1); clearTable()');
    assert.equal(run('balls.length'), 0);
    run('undo()');
    assert.equal(run('balls.length'), 4);
    assert.equal(run('selectedRouteIndex'), 1);
    assert.equal(run('hasCalculated'), true);
    assert.equal(element('btnRedo').disabled, false);
    run('redo()');
    assert.equal(run('balls.length'), 0);
    run("undo(); addBall(900, 750, 'obstacle'); redo()");
    assert.equal(run('balls.length'), 5);
    assert.equal(element('btnRedo').disabled, true);
    assert.equal(run('calculatedRoutes.length'), 0);
  });

  it('allows a ball drag while waiting for a pocket and cancels it atomically', async () => {
    const { run } = await createApp();
    run(`
      addBall(500,400,'cue'); addBall(1800,1000,'target');
      function at(x, y) {
        const p = toCanvas(x, y);
        return { pointerId: 1, pointerType: 'touch', clientX: p.x, clientY: p.y, preventDefault(){} };
      }
      beginTableGesture(at(500,400)); moveTableGesture(at(510,400)); moveTableGesture(at(530,400));
    `);
    assert.equal(run('selectedType'), 'pocket');
    assert.equal(run('longPressTimer'), null);
    assert.ok(run('balls[0].x > 520'));
    run('finishTableGesture(at(530,400), true)');
    assert.equal(run('balls[0].x'), 500);
    assert.equal(run('undoStack.length'), 2);
    run('beginTableGesture(at(500,400)); moveTableGesture(at(700,400)); finishTableGesture(at(700,400))');
    assert.equal(run('undoStack.length'), 3);
    run('undo()');
    assert.equal(run('balls[0].x'), 500);
  });

  it('rolls back dismissed shot edits and invalidates a running shot upon a route or setting change', async () => {
    const { run } = await createApp();
    run('loadDemo(); const savedSpeed = cueSpeed; openAimModal(); cueSpeed = 9; cueFaceHitX = .71; closeAimModal()');
    assert.equal(run('cueSpeed === savedSpeed && cueFaceHitX === .5'), true);
    run('runSimulation(calculatedRoutes[0]); chooseRoute(1)');
    assert.equal(run('!simRunning && !simResult && selectedRouteIndex === 1'), true);
    run("customRoute = { simulationAssessment: 'stale' }; chooseRoute(1)");
    assert.equal(run('customRoute'), null);
    run("calculatedRoutes[1].simulationAssessment = 'stale'; runSimulation(calculatedRoutes[1]); shotSettingsChanged()");
    assert.equal(run('simRunning'), false);
    assert.equal(run('calculatedRoutes[1].simulationAssessment'), undefined);
  });
});

describe('photo correction workflow', () => {
  it('keeps warnings on a solved layout and prevents an invalid import without losing edits', async () => {
    const { run, element } = await createApp();
    run(`
      photoSourceImage = { width: 1000, height: 500 };
      photoSession = createPhotoSession(photoSourceImage, {
        quad:[{x:0,y:0},{x:999,y:0},{x:999,y:499},{x:0,y:499}],
        balls:[{x:640,y:450,kind:'cue'}, {x:1800,y:640,kind:'object'}],
      });
      photoAnalysis = { warnings:['请检查四角'] };
      editPhoto(toggleLegalTarget(photoSession, 'ball-2'));
    `);
    assert.equal(run('!!photoSolution'), true);
    assert.equal(element('photoWarnings').hidden, false);
    assert.match(element('photoWarnings').textContent, /请检查四角/);
    assert.equal(element('photoApply').disabled, false);
    run("editPhoto(addPhotoMarker(photoSession,{x:photoSession.markers[0].sourceX,y:photoSession.markers[0].sourceY})); applyPhotoLayout()");
    assert.equal(run('balls.length'), 0);
    assert.equal(element('photoApply').disabled, true);
    assert.match(element('photoStatus').textContent, /重叠/);
    run('undoPhotoEdit(); applyPhotoLayout()');
    assert.equal(run('balls.length'), 2);
    assert.equal(run('photoSession'), null);
    assert.equal(run('photoSourceImage'), null);
    assert.equal(run('photoUndoStack.length'), 0);
    run('undo()');
    assert.equal(run('balls.length'), 0);
  });
});
