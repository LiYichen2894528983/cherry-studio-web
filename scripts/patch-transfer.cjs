'use strict';

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Unexpected upstream backup runtime: ' + anchor.slice(0, 100));
  return source.replace(anchor, () => replacement);
}

const notify = 'globalThis[Symbol.for("cherry-web.backup-transfer")]?.';
const relaunch = '(()=>{const restart=()=>t.n.relaunch(),wait=globalThis[Symbol.for("cherry-web.restore-relaunch")];wait?wait(restart):restart()})()';

function patchBackupMain(source) {
  // A restore journal is committed before these calls. The gateway acknowledges it
  // before letting the original Electron relaunch method exit the container.
  for (const next of ['async restoreUnlocked', 'async restoreFromS3', 'async ensurePrivateDir']) {
    source = replaceOnce(source, 't.n.relaunch()})}' + next, relaunch + '})}' + next);
  }
  source = replaceOnce(source,
    'c.reset(),p=await s.putFileContents(i,e,{overwrite:!0,signal:u,onUploadProgress:()=>c.reset()}),u.throwIfAborted()',
    `c.reset(),${notify}('remote-upload',0,e.length),p=await s.putFileContents(i,e,{overwrite:!0,signal:u,onUploadProgress:event=>{c.reset();${notify}('remote-upload',event?.loaded,event?.total??e.length)}}),u.throwIfAborted()`);
  source = replaceOnce(source,
    'p=await s.putFileContents(i,t,{overwrite:!0,contentLength:e,signal:u,onUploadProgress:()=>c.reset()}),u.throwIfAborted()',
    `${notify}('remote-upload',0,e);p=await s.putFileContents(i,t,{overwrite:!0,contentLength:e,signal:u,onUploadProgress:event=>{c.reset();${notify}('remote-upload',event?.loaded,event?.total??e)}}),u.throwIfAborted()`);
  if (source.includes('await(0,Pe.pipeline)(r.createReadStream(e),GV.createWriteStream(a)),await this.restoreUnlocked(a)')) {
    source = replaceOnce(source,
      'await(0,Pe.pipeline)(r.createReadStream(e),GV.createWriteStream(a)),await this.restoreUnlocked(a)',
      `let loaded=0;${notify}('remote-download',loaded,void 0);await(0,Pe.pipeline)(r.createReadStream(e),new GV.Transform({transform(chunk,encoding,done){loaded+=chunk.length;${notify}('remote-download',loaded,void 0);done(null,chunk)}}),GV.createWriteStream(a)),await this.restoreUnlocked(a)`);
  } else {
    source = replaceOnce(source,
      'await(0,Oe.pipeline)(r.createReadStream(e),JV.createWriteStream(a)),await this.restoreUnlocked(a)',
      `let loaded=0;${notify}('remote-download',loaded,void 0);await(0,Oe.pipeline)(r.createReadStream(e),new JV.Transform({transform(chunk,encoding,done){loaded+=chunk.length;${notify}('remote-download',loaded,void 0);done(null,chunk)}}),JV.createWriteStream(a)),await this.restoreUnlocked(a)`);
  }
  return source;
}

function patchS3Storage(source) {
  source = replaceOnce(source,
    'return await new df({client:this.client,abortController:a,params:{Bucket:this.bucket,Key:this.buildKey(e),Body:t,ContentType:n,ContentLength:r}}).done()',
    `let upload=new df({client:this.client,abortController:a,params:{Bucket:this.bucket,Key:this.buildKey(e),Body:t,ContentType:n,ContentLength:r}});${notify}('remote-upload',0,r);upload.on('httpUploadProgress',progress=>${notify}('remote-upload',progress.loaded,progress.total??r));const result=await upload.done();${notify}('remote-upload',r,r);return result`);
  source = replaceOnce(source, 'return t.Body}catch(e){throw ae.t(ff,`[S3Storage] Error getting object:',
    `let loaded=0,total=t.ContentLength;${notify}('remote-download',loaded,total);return n.Readable.from((async function*(){for await(const chunk of t.Body){loaded+=chunk.length;${notify}('remote-download',loaded,total);yield chunk}})(),{objectMode:false})}catch(e){throw ae.t(ff,\`[S3Storage] Error getting object:`);
  return source;
}

module.exports = { patchBackupMain, patchS3Storage };
