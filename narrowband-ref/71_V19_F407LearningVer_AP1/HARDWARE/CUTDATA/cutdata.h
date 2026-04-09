#ifndef _CUTDATA_H_
#define _CUTDATA_H_ 
#include "sys.h"
#include "rtklib.h"

void rtksvrinit(rtksvr_t *svr);
u32 getbitu(const unsigned char *buff, int pos, int len);
unsigned int rtk_crc24q(const unsigned char *buff, int len);
int input_rtcm3(rtksvr_t *svr, unsigned char data);
u16 decoderaw(rtksvr_t *svr);
int decode_rtcm3(rtksvr_t *svr);
int decode_msm5(rtksvr_t *svr,rtcm_t *rtcm);
void resizebuff(unsigned char* inputArray, int inputLength, int position, int length, unsigned char* outputArray);
void deletebuffend(unsigned char* inputArray, int inputLength, int position);
void deletebuffbegin(unsigned char* inputArray, int inputlength, int length, unsigned char* outputArray);
void fixbuff(unsigned char* inputArray1, int Bytelength1, int Bitlength1, unsigned char* inputArray2, int Bytelength2, int Bitlength2,  unsigned char* outputArray);
void fixlength(u8 *a, u8 *b, u8 *c);
void setBit(unsigned char* inputArray1, u8 num);
void setZero(unsigned char* inputArray1, u8 num);
void savesinglesignal(unsigned char* inputArray, u8* length ,u16 ncellall, u8* cellmask);
void deleteexsat(unsigned char* inputArray, unsigned char* length,u16 nsat1, u16 exnum, u16 index);
void getcellmask(u8* inputArray,u8* length,u8 nsat);
u16 splicBeiDou(unsigned char* inputbuff, unsigned char* outputbuff, int inputlength);


#endif
