// Generated structural fixtures only. No photographs or captured client files.
export const syntheticPNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS5cAAAAASUVORK5CYII=','base64');
export const syntheticJPEG=Buffer.concat([
 Buffer.from([255,216]),
 Buffer.from([255,219,0,67,0,...Array(64).fill(1)]),
 Buffer.from([255,192,0,17,8,0,8,0,8,3,1,17,0,2,17,0,3,17,0]),
 Buffer.from([255,196,0,20,0,1,...Array(15).fill(0),0]),
 Buffer.from([255,218,0,12,3,1,0,2,0,3,0,0,63,0,16,32,48,255,217])
]);
export const syntheticJPEGWithMetadata=Buffer.concat([syntheticJPEG.subarray(0,2),Buffer.from([255,225,0,10]),Buffer.from('testmeta'),syntheticJPEG.subarray(2)]);
// Deliberately fake decoder used only for source binding/crash tests; real
// runtime images always use the locally built and fingerprinted Swift decoder.
export const decodeSyntheticJPEG=()=>({version:1,format:'RGBA8-sRGB',width:8,height:8,orientation:1,pixelSHA256:'a'.repeat(64)});
