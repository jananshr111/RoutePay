function errorHandler(err,req,res,next){
 if(res.headersSent)return next(err);
 if(err.code==='P2002')return res.status(409).json({error:'Record conflicts with an existing unique record'});
 if(err.code==='P2025')return res.status(404).json({error:'Record not found'});
 if(err.code==='P2003')return res.status(409).json({error:'Invalid or protected record relationship'});
 if(err.code==='P2034')return res.status(409).json({error:'Concurrent update conflict; retry the request'});
 if(err.name==='MulterError')return res.status(err.code==='LIMIT_FILE_SIZE'?413:400).json({error:'Invalid upload or upload limit exceeded'});
 if(err.type==='entity.parse.failed')return res.status(400).json({error:'Malformed JSON'});
 if(err.type==='entity.too.large')return res.status(413).json({error:'Request body too large'});
 if(Number.isInteger(err.status)&&err.status>=400&&err.status<500)return res.status(err.status).json({error:err.message,...(err.details?{details:err.details}:{})});
 console.error('RoutePay internal error:',err.code||err.name||'unknown');
 return res.status(500).json({error:'Internal server error'});
}
function asyncHandler(fn){return(req,res,next)=>Promise.resolve().then(()=>fn(req,res,next)).catch(next);}
module.exports={errorHandler,asyncHandler};
