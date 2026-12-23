const fs=require('fs');
require('dotenv').config({path:fs.existsSync('.env.local')?'.env.local':'.env'});
const prisma=require('./config/prisma');
const app=require('./app');
const port=Number(process.env.PORT||3000);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT must be 1-65535');
async function main(){
 await prisma.$connect();
 const server=app.listen(port,process.env.HOST||'127.0.0.1',()=>console.log(`RoutePay backend listening on port ${port}`));
 let stopping=false;
 async function stop(){if(stopping)return;stopping=true;server.close(async()=>{await prisma.$disconnect();process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();}
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
main().catch(err=>{console.error('RoutePay startup failed:',err.code||err.message);process.exitCode=1;prisma.$disconnect();});
