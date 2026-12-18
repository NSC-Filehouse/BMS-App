const router = require('express').Router();
const { requireMandantRead } = require('../middlewares/mandant.middleware');
const { requirePilotFeature } = require('../middlewares/pilot-feature.middleware');
const { asyncHandler, sendEnvelope } = require('../utils');
const { positiveId } = require('../options/purchase-source');
const review = require('../options/review');

const guard=[requireMandantRead,requirePilotFeature('optionReview'),(_req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  next();
}];
router.get('/option-reviews',...guard,asyncHandler(async(_req,res)=>{
  sendEnvelope(res,{data:await review.pendingList()});
}));
router.get('/option-reviews/:id',...guard,asyncHandler(async(req,res)=>{
  const {original}=await review.loadReview(positiveId(req.params.id));
  sendEnvelope(res,{data:{...original,targets:await review.targets()}});
}));
router.get('/option-reviews/:id/choices',...guard,asyncHandler(async(req,res)=>{
  const {original}=await review.loadReview(positiveId(req.params.id));
  sendEnvelope(res,{data:await review.choices(positiveId(req.query.target),original.head.supplierName)});
}));
router.get('/option-reviews/:id/positions/:positionId/articles',...guard,asyncHandler(async(req,res)=>{
  const q=String(req.query.q || '').trim().slice(0,150);
  sendEnvelope(res,{data:await review.articles(positiveId(req.params.id),positiveId(req.params.positionId),positiveId(req.query.target),q)});
}));
router.post('/option-reviews/:id/approve',...guard,asyncHandler(async(req,res)=>{
  await review.approve(positiveId(req.params.id),req.body || {},req.userIdentity);
  sendEnvelope(res,{data:{approved:true}});
}));
module.exports=router;
