import crypto from 'node:crypto';import path from 'node:path';import {privateFile} from './installation.js';
export function clientAssertion(config){
 const cert=new crypto.X509Certificate(privateFile(path.join(config.dataDir,'microsoft-public.pem'))),key=privateFile(path.join(config.dataDir,'microsoft.key'));if(cert.checkPrivateKey(crypto.createPrivateKey(key))!==true||Date.parse(cert.validTo)<Date.now()+86400000)throw Error('Microsoft certificate mismatch or nearing expiry');
 const now=Math.floor(Date.now()/1000),encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');const header={alg:'PS256',typ:'JWT','x5t#S256':crypto.createHash('sha256').update(cert.raw).digest('base64url')},claims={aud:'https://login.microsoftonline.com/'+config.microsoft.tenantId+'/oauth2/v2.0/token',iss:config.microsoft.clientId,sub:config.microsoft.clientId,jti:crypto.randomUUID(),nbf:now-30,iat:now,exp:now+300},unsigned=encode(header)+'.'+encode(claims);
 return unsigned+'.'+crypto.sign('sha256',Buffer.from(unsigned),{key,padding:crypto.constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64url');
}
