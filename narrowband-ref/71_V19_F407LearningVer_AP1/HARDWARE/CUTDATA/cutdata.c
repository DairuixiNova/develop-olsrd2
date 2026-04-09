#include "led.h"
#include "cutdata.h"

#include "rtklib.h"
#include "stdlib.h"
#include "math.h"
#include "sys.h"

const unsigned int tbl_CRC24Q[]={
    0x000000,0x864CFB,0x8AD50D,0x0C99F6,0x93E6E1,0x15AA1A,0x1933EC,0x9F7F17,
    0xA18139,0x27CDC2,0x2B5434,0xAD18CF,0x3267D8,0xB42B23,0xB8B2D5,0x3EFE2E,
    0xC54E89,0x430272,0x4F9B84,0xC9D77F,0x56A868,0xD0E493,0xDC7D65,0x5A319E,
    0x64CFB0,0xE2834B,0xEE1ABD,0x685646,0xF72951,0x7165AA,0x7DFC5C,0xFBB0A7,
    0x0CD1E9,0x8A9D12,0x8604E4,0x00481F,0x9F3708,0x197BF3,0x15E205,0x93AEFE,
    0xAD50D0,0x2B1C2B,0x2785DD,0xA1C926,0x3EB631,0xB8FACA,0xB4633C,0x322FC7,
    0xC99F60,0x4FD39B,0x434A6D,0xC50696,0x5A7981,0xDC357A,0xD0AC8C,0x56E077,
    0x681E59,0xEE52A2,0xE2CB54,0x6487AF,0xFBF8B8,0x7DB443,0x712DB5,0xF7614E,
    0x19A3D2,0x9FEF29,0x9376DF,0x153A24,0x8A4533,0x0C09C8,0x00903E,0x86DCC5,
    0xB822EB,0x3E6E10,0x32F7E6,0xB4BB1D,0x2BC40A,0xAD88F1,0xA11107,0x275DFC,
    0xDCED5B,0x5AA1A0,0x563856,0xD074AD,0x4F0BBA,0xC94741,0xC5DEB7,0x43924C,
    0x7D6C62,0xFB2099,0xF7B96F,0x71F594,0xEE8A83,0x68C678,0x645F8E,0xE21375,
    0x15723B,0x933EC0,0x9FA736,0x19EBCD,0x8694DA,0x00D821,0x0C41D7,0x8A0D2C,
    0xB4F302,0x32BFF9,0x3E260F,0xB86AF4,0x2715E3,0xA15918,0xADC0EE,0x2B8C15,
    0xD03CB2,0x567049,0x5AE9BF,0xDCA544,0x43DA53,0xC596A8,0xC90F5E,0x4F43A5,
    0x71BD8B,0xF7F170,0xFB6886,0x7D247D,0xE25B6A,0x641791,0x688E67,0xEEC29C,
    0x3347A4,0xB50B5F,0xB992A9,0x3FDE52,0xA0A145,0x26EDBE,0x2A7448,0xAC38B3,
    0x92C69D,0x148A66,0x181390,0x9E5F6B,0x01207C,0x876C87,0x8BF571,0x0DB98A,
    0xF6092D,0x7045D6,0x7CDC20,0xFA90DB,0x65EFCC,0xE3A337,0xEF3AC1,0x69763A,
    0x578814,0xD1C4EF,0xDD5D19,0x5B11E2,0xC46EF5,0x42220E,0x4EBBF8,0xC8F703,
    0x3F964D,0xB9DAB6,0xB54340,0x330FBB,0xAC70AC,0x2A3C57,0x26A5A1,0xA0E95A,
    0x9E1774,0x185B8F,0x14C279,0x928E82,0x0DF195,0x8BBD6E,0x872498,0x016863,
    0xFAD8C4,0x7C943F,0x700DC9,0xF64132,0x693E25,0xEF72DE,0xE3EB28,0x65A7D3,
    0x5B59FD,0xDD1506,0xD18CF0,0x57C00B,0xC8BF1C,0x4EF3E7,0x426A11,0xC426EA,
    0x2AE476,0xACA88D,0xA0317B,0x267D80,0xB90297,0x3F4E6C,0x33D79A,0xB59B61,
    0x8B654F,0x0D29B4,0x01B042,0x87FCB9,0x1883AE,0x9ECF55,0x9256A3,0x141A58,
    0xEFAAFF,0x69E604,0x657FF2,0xE33309,0x7C4C1E,0xFA00E5,0xF69913,0x70D5E8,
    0x4E2BC6,0xC8673D,0xC4FECB,0x42B230,0xDDCD27,0x5B81DC,0x57182A,0xD154D1,
    0x26359F,0xA07964,0xACE092,0x2AAC69,0xB5D37E,0x339F85,0x3F0673,0xB94A88,
    0x87B4A6,0x01F85D,0x0D61AB,0x8B2D50,0x145247,0x921EBC,0x9E874A,0x18CBB1,
    0xE37B16,0x6537ED,0x69AE1B,0xEFE2E0,0x709DF7,0xF6D10C,0xFA48FA,0x7C0401,
    0x42FA2F,0xC4B6D4,0xC82F22,0x4E63D9,0xD11CCE,0x575035,0x5BC9C3,0xDD8538
};

u32 getbitu(const unsigned char *buff, int pos, int len){
    unsigned int bits=0;
    int i;
    for (i=pos;i<pos+len;i++) {
        bits=(bits<<1)+((buff[i/8]>>(7-i%8))&1u);
        if(pos == 78) ;
        }
    return bits;
}

/* crc-24q parity --------------------------------------------------------------
* compute crc-24q parity for sbas, rtcm3
* args   : unsigned char *buff I data
*          int    len    I      data length (bytes)
* return : crc-24Q parity
* notes  : see reference [2] A.4.3.3 Parity
*-----------------------------------------------------------------------------*/
unsigned int rtk_crc24q(const unsigned char *buff, int len)
{
    unsigned int crc=0;
    int i;
    
    for (i=0;i<len;i++) crc=((crc<<8)&0xFFFFFF)^tbl_CRC24Q[(crc>>16)^buff[i]];
    return crc;
}


/*删除数组结尾指定位数的数据*/
/*输入数组，输入数组长度，要删除的位置起点*/
void deletebuffend(unsigned char* inputArray, int inputLength, int position){
    int i=0;
    int startByte = position / 8;
    int startBit = position % 8;
    unsigned char mask = ~((1 << (8-startBit)) - 1);
    for(i=startByte;i<inputLength;i++){
        if (i==startByte) {
            inputArray[i] &= mask;
        }
        else{
            inputArray[i] = 0x00;
        }
        
    }
}

/*删除数组开头指定位数的数据*/
/*输入数组，输入数组长度，要删除的长度*/
void deletebuffbegin(unsigned char* inputArray, int inputlength, int length, unsigned char* outputArray){
    int i=0;
    int Byte = length / 8;
    int Bit = length % 8;
    unsigned char mask = (1 << (8-Bit)) - 1;

    for(i=0;i<inputlength;i++){
        unsigned char temp = inputArray[Byte+i] << Bit;
        if(Byte+i+1 == inputlength - 1){
            outputArray[i] = temp;
        }
        else{
            temp |= inputArray[Byte+i+1] >> (8 - Bit);
            outputArray[i] = temp;
        }
    }

}


/*输入两个字节数组的指针，以及两个字节数组的长度，将第二个数组拼接到第一个数组后面*/
void fixbuff(unsigned char* inputArray1, int Bytelength1, int Bitlength1, unsigned char* inputArray2, int Bytelength2, int Bitlength2,  unsigned char* outputArray){
    int i = 0;
    int j = 0;
    unsigned char temp;
    u8 tempbuff[256];
    for(j=0;j<256;j++){
        tempbuff[j] = inputArray1[j];
    }
    for(j=0;j<Bytelength1;j++){
        outputArray[j] = tempbuff[j];
        i++;
    }
    if(i == Bytelength1){
        temp = ~((1 << (8-Bitlength1))-1);
        outputArray[i] = tempbuff[i]&temp;
    }
    for(j=0;j<=Bytelength2;j++){
        temp = inputArray2[j] >> Bitlength1;
        outputArray[i] |= temp;
        temp = inputArray2[j] << (8-Bitlength1);
        outputArray[i+1] |= temp;
        i++;
    }
}

/*将输入数组的第num位置1*/
void setBit(unsigned char* inputArray1, u8 num){
    int Byte = num/8;
    int Bit = num%8;
    if(Bit ==0){
        inputArray1[Byte-1] |= 0x01;
    }
    else{
        inputArray1[Byte] |= 1 << (8-Bit);
    }
    
}

/*将输入数组的第num位置0*/
void setZero(unsigned char* inputArray1, u8 num){
    int Byte = num/8;
    int Bit = num%8;
    if(Bit ==0){
        inputArray1[Byte-1] &= 0xfe;
    }
    else{
        inputArray1[Byte] &= ~(1 << (8-Bit));
    }
    
}




/*长度单位拼接*/
void fixlength(u8 *a, u8 *b, u8 *c){
    c[0]=a[0]+b[0];
    c[1]=a[1]+b[1];
    if(c[1]>8){
        c[0]++;
        c[1]-=8;
    }
}



/*删除数组中间某个部分，并将剩余数据拼接*/
/*输入数组，输入数组长度，要删除的位置起点，从该起点起往后删除的位数的长度，输出数组*/
void  resizebuff(unsigned char* inputArray, int inputLength, int position, int length, unsigned char* outputArray) {
    // 计算输入数组中指定位置和长度所占的字节数和位偏移量
    int i;
    int startByte = position / 8;
    int startBit = position % 8;
    int endByte = (position + length) / 8;
    int endBit = (position + length) % 8;
    int type = 0;
    int offset = 0;

    // 拷贝删除指定位数后的数组到输出数组
    int outputIndex = 0;
    for (i = 0; i < inputLength; i++) {
        if (i < startByte) {
            outputArray[outputIndex] = inputArray[i];
            outputIndex++;
        }
        if (i == startByte) {
            unsigned char mask = ~((1 << (8-startBit)) - 1);
            outputArray[outputIndex] = (inputArray[i] & mask);
            outputIndex++;
        }
        if (i == endByte) {
            unsigned char mask = (1 << (8-endBit) ) - 1;
            if (startBit == endBit){
                type = 0;
                outputArray[outputIndex-1] |= (inputArray[i] & mask);
            }
            else if (startBit + 8 - endBit < 8) {
                type = 1;
                offset = 8-startBit-(8-endBit);
                outputArray[outputIndex-1] |= ((inputArray[i] & mask) << endBit) >> startBit ;
            }
            else if (startBit + 8 - endBit > 8) {
                type = 2;
                offset = startBit - endBit;
                outputArray[outputIndex-1] |= (inputArray[i] & mask) >> offset;
            }
        }
        if (i > endByte){
            if (type == 0){
                outputArray[outputIndex] = inputArray[i];
                outputIndex++;
            }
            else if (type == 1){
                unsigned char temp = inputArray[i] >> (8-offset);
                outputArray[outputIndex-1] |= temp;
                temp = inputArray[i] << offset;
                outputArray[outputIndex] |= temp;
                outputIndex++;
            }
            else if (type == 2){
                unsigned char temp = inputArray[i-1] << (8-offset);
                outputArray[outputIndex] |= temp;
                temp = inputArray[i] >> offset;
                outputArray[outputIndex] |= temp;
                outputIndex++;
                if(i==inputLength-1){
                    temp = inputArray[i] << (8-offset);
                    outputArray[outputIndex] |= temp;
                } 
            }
        }
    }
}

void getcellmask(u8* inputArray,u8* length,u8 nsat){
    int i =0;
    u8 Byte = nsat/8;
    u8 Bit = nsat%8;
    length[0] = Byte;
    length[1] = Bit;
    for(i=0;i<Byte;i++){
        inputArray[i] = 0xff;
    }
    for(i=1;i<=Bit;i++){
        setBit(inputArray,8*Byte+i);
    }
}


void savesinglesignal(unsigned char* inputArray, u8* length ,u16 ncellall, u8* cellmask){
    int i=0;
    int j=0;
    int n=0;
    u32 count = 0;
    u8 ncell = 0;
    u8 temp[256]={0};
    u32 bits = length[0]*8+length[1];
    for(i=0;i<ncellall;i++){
        if(!cellmask[i]) continue;
        ncell++;
        if(i%2==1){
            resizebuff(inputArray,256,15*j,15,temp);
            count++;
            for(n=0;n<256;n++){
                inputArray[n] = temp[n];
                temp[n]=0;
            }
        continue;
        }
        j++;
    }
    ncell -= count;
    bits -= count*15;

    j=0;
    for(i=0;i<ncellall;i++){
        if(!cellmask[i]) continue;
        if(i%2==1){
            resizebuff(inputArray,256,ncell*15+22*j,22,temp);
            for(n=0;n<256;n++){
                inputArray[n] = temp[n];
                temp[n]=0;
            }
        continue;
        }
        j++;
    }
    bits -= count*22;

    j=0;
    for(i=0;i<ncellall;i++){
        if(!cellmask[i]) continue;
        if(i%2==1){
            resizebuff(inputArray,256,ncell*(15+22)+4*j,4,temp);
            for(n=0;n<256;n++){
                inputArray[n] = temp[n];
                temp[n]=0;
            }
        continue;
        }
        j++;
    }
    bits -= count*4;

    j=0;
    for(i=0;i<ncellall;i++){
        if(!cellmask[i]) continue;
        if(i%2==1){
            resizebuff(inputArray,256,ncell*(15+22+4)+1*j,1,temp);
            for(n=0;n<256;n++){
                inputArray[n] = temp[n];
                temp[n]=0;
            }
        continue;
        }
        j++;
    }
    bits -= count*1;

    j=0;
    for(i=0;i<ncellall;i++){
        if(!cellmask[i]) continue;
        if(i%2==1){
            resizebuff(inputArray,256,ncell*(15+22+4+1)+6*j,6,temp);
            for(n=0;n<256;n++){
                inputArray[n] = temp[n];
                temp[n]=0;
            }
        continue;
        }
        j++;
    }
    bits -= count*6;

    length[0] = bits/8;
    length[1] = bits%8;

}

void deleteexsat(unsigned char* inputArray, unsigned char* length,u16 nsat1, u16 exnum, u16 index){
    int i=0;
    int j=0;
    int n=0;
    u8 temp[256]={0};
    u32 bits = length[0]*8+length[1];
    u8 innum = nsat1 - exnum;
    if(index==0){
        resizebuff(inputArray,256,8*innum,8*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        resizebuff(inputArray,256,12*innum,4*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        resizebuff(inputArray,256,22*innum,10*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        bits -= exnum*22;
    }
    if(index==1){
        resizebuff(inputArray,256,15*innum,15*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        resizebuff(inputArray,256,37*innum,22*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        resizebuff(inputArray,256,41*innum,4*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        resizebuff(inputArray,256,42*innum,1*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        resizebuff(inputArray,256,48*innum,6*exnum,temp);
        for(i=0;i<256;i++){
            inputArray[i]=temp[i];
            temp[i]=0;
        }
        bits -= exnum*48;
    }
    length[0]=bits/8;
    length[1]=bits%8;
    
}


void rtksvrinit(rtksvr_t *svr){
    int i =0;
    svr->nb=0;
    svr->nsat=svr->nsig=svr->ncell=0;
    for(i=0;i<1024;i++){
        svr->buff[i]=0;
    }
    for(i=0;i<512;i++){
        svr->cutbuff[i]=0;
    }
    for(i=0;i<256;i++){
        svr->headbuff[i]=0;
        svr->satbuff0[i]=0;
        svr->satbuff1[i]=0;
        svr->sigbuff0[i]=0;
        svr->sigbuff1[i]=0;
    }
    for(i=0;i<4;i++){
        svr->cellmask[i]=0;
    }
    for(i=0;i<2;i++){
        svr->satnum[i]=0;
    }
    for(i=0;i<2;i++){
        svr->cutbuff_length[i]=svr->headbuff_length[i]=svr->satbuff0_length[i]=svr->satbuff1_length[i]=svr->sigbuff0_length[i]=svr->sigbuff1_length[i]=svr->cellmask_length[i]=0;
    }
    for(i=0;i<64;i++){
        svr->sat[i]=0;
    }
    for(i=0;i<32;i++){
        svr->sig[i]=0;
    }
    
    svr->rtcm.nbyte=0;
    //memset(&(svr->rtcm),0,sizeof(rtcm_t));
    //初始化rtcm
    memset(&(svr->rtcm),0,sizeof(rtcm_t));

}

int decode_msm5(rtksvr_t *svr,rtcm_t *rtcm){
    u8 nsat=0,nsig=0;
    int crc=0;
    u32 i=24,j=0;
    u32 sync,mask,ncell=0;
    u8 sat[64]={0};
    u8 sig[32]={0};
    u8 cellmask[64]={0};
    i+=54;
    sync = getbitu(rtcm->buff,i, 1); i+=19;

    if (sync == 1)
    {
        for (j = 1; j <= 64; j++)
        { /*数组sats存放了观测到的卫星的prn号，nsat则是一共观测到的卫星的数量*/
            mask = getbitu(rtcm->buff, i, 1); i += 1;
            if (mask) sat[nsat++] = j;
        }
        for (j = 1; j <= 32; j++)
        { /*数组sigs存放了观测到的信号，nsig则是一共观测到的信号的数量*/
            mask = getbitu(rtcm->buff, i, 1); i += 1;
            if (mask) sig[nsig++] = j;
        }
        ncell = nsat * nsig;
        for(j=0;j<64;j++){
            svr->sat[j]=sat[j];
        }
        for(j=0;j<32;j++){
            svr->sig[j]=sig[j];
        }
        svr->nsat0 = nsat;
        svr->nsig=nsig;
        svr->ncell=ncell;
        //将头部数据保存,此时i指向cellmask的前一位
        svr->headbuff_length[0] = i/8;
        svr->headbuff_length[1] = i%8;
        for(j = 0; j <= svr->headbuff_length[0]; j++){
            svr->headbuff[j] = rtcm->buff[j];
            if(j==svr->headbuff_length[0]) svr->headbuff[j] &= ~((1 << (8-svr->headbuff_length[1])) - 1);
        }
        //将第一部分卫星数据保存
        i += ncell+1;   //此时i指向sat数据的第一位
        deletebuffbegin(rtcm->buff, sizeof(rtcm->buff), i-1,svr->satbuff0);
        svr->satbuff0_length[0] = nsat * (8 + 4 + 10)/8;
        svr->satbuff0_length[1] = nsat * (8 + 4 + 10)%8;
        deletebuffend(svr->satbuff0, sizeof(svr->satbuff0), (8+4+10) * nsat );
        //将第一部分信号数据保存
        i += nsat * (8+4+10+14);  //此时i指向sig数据的第一位
        deletebuffbegin(rtcm->buff, sizeof(rtcm->buff), i-1,svr->sigbuff0);
        svr->sigbuff0_length[0] = (ncell * (63-15))/8;
        svr->sigbuff0_length[1] = (ncell * (63-15))%8;
        deletebuffend(svr->sigbuff0, sizeof(svr->sigbuff0), (63-15) * ncell);

        return 0;
    }
    else if (sync == 0){
        for (j = 1; j <= 64; j++)
        { /*数组sats存放了观测到的卫星的prn号，nsat则是一共观测到的卫星的数量*/
            mask = getbitu(rtcm->buff, i, 1); i += 1;
            if (mask) sat[nsat++] = j;
        }

        for (j = 1; j <= 32; j++)
        { /*数组sigs存放了观测到的信号，nsig则是一共观测到的信号的数量*/
            mask = getbitu(rtcm->buff, i, 1); i += 1;
            if (mask) sig[nsig++] = j;
        }
        for (j=0;j<nsat*nsig;j++) {
        cellmask[j]=getbitu(rtcm->buff,i,1); i+=1;
        if (cellmask[j]) ncell++;
        }
        
        for(j=svr->nsat0;j<64;j++){
            svr->sat[j]=sat[j-svr->nsat0];
        }
        for(j=svr->nsig;j<32;j++){
            svr->sig[j]=sig[j-svr->nsig];
        }
        svr->nsat1 = nsat;
        svr->nsat = svr->nsat0 + svr->nsat1;
        //svr->nsig+=nsig;
        svr->ncell = svr->nsat;
        //此时i指向sat数据的前一位
        //将第二部分卫星数据保存
        resizebuff(rtcm->buff, sizeof(rtcm->buff), 0, i,svr->satbuff1);
        svr->satbuff1_length[0] = nsat * (8 + 4 + 10)/8;
        svr->satbuff1_length[1] = nsat * (8 + 4 + 10)%8;
        deletebuffend(svr->satbuff1, sizeof(svr->satbuff1), (8+4+10) * nsat);
        //将第二部分信号数据保存
        i += nsat * (8+4+10+14);  //此时i指向sig数据的前一位
        resizebuff(rtcm->buff, sizeof(rtcm->buff),0,i,svr->sigbuff1);
        svr->sigbuff1_length[0] = ncell * (63-15)/8;
        svr->sigbuff1_length[1] = ncell * (63-15)%8;
        deletebuffend(svr->sigbuff1, sizeof(svr->sigbuff1), (63-15) * ncell);
        //将双频的卫星数据改为单频
        if (nsig > 1){
            savesinglesignal(svr->sigbuff1,svr->sigbuff1_length,nsig*nsat,cellmask);
        }
        //保证不超过210字节
        //printf("original nsat is %d, nsat0 is %d, nsat1 is %d\r\n",svr->nsat,svr->nsat0,svr->nsat1);
        if (svr->nsat > 20) {
            //printf("nsat more than 20, nsat is %d\r\n",svr->nsat);
            deleteexsat(svr->satbuff1,svr->satbuff1_length,svr->nsat1,svr->nsat-20,0);
            deleteexsat(svr->sigbuff1,svr->sigbuff1_length,svr->nsat1,svr->nsat-20,1);
            svr->nsat1 -= (svr->nsat-20);
            svr->nsat = 20;
        }
        //printf("now nsat is %d, nsat0 is %d, nsat1 is %d\r\n",svr->nsat,svr->nsat0,svr->nsat1);
        //将五部分数据拼接在一起
        getcellmask(svr->cellmask,svr->cellmask_length,svr->nsat);
        svr->satnum[0] = (svr->nsat0 << 4 & 0xf0) | (svr->nsat1 & 0x0f);
        fixbuff(svr->headbuff,svr->headbuff_length[0],svr->headbuff_length[1],svr->cellmask,svr->cellmask_length[0],svr->cellmask_length[1],svr->cutbuff);
        fixlength(svr->headbuff_length,svr->cellmask_length,svr->cutbuff_length);
        fixbuff(svr->cutbuff,svr->cutbuff_length[0],svr->cutbuff_length[1],svr->satnum,1,0,svr->cutbuff);
        svr->cutbuff_length[0]+=1;
        fixbuff(svr->cutbuff,svr->cutbuff_length[0],svr->cutbuff_length[1],svr->satbuff0,svr->satbuff0_length[0],svr->satbuff0_length[1],svr->cutbuff);
        fixlength(svr->cutbuff_length,svr->satbuff0_length,svr->cutbuff_length);
        fixbuff(svr->cutbuff,svr->cutbuff_length[0],svr->cutbuff_length[1],svr->satbuff1,svr->satbuff1_length[0],svr->satbuff1_length[1],svr->cutbuff);
        fixlength(svr->cutbuff_length,svr->satbuff1_length,svr->cutbuff_length);
        fixbuff(svr->cutbuff,svr->cutbuff_length[0],svr->cutbuff_length[1],svr->sigbuff0,svr->sigbuff0_length[0],svr->sigbuff0_length[1],svr->cutbuff);
        fixlength(svr->cutbuff_length,svr->sigbuff0_length,svr->cutbuff_length);
        fixbuff(svr->cutbuff,svr->cutbuff_length[0],svr->cutbuff_length[1],svr->sigbuff1,svr->sigbuff1_length[0],svr->sigbuff1_length[1],svr->cutbuff);
        fixlength(svr->cutbuff_length,svr->sigbuff1_length,svr->cutbuff_length);
        // printf("sat is :");
        // for(j=0;j<20;j++){
        //     printf("%d ",svr->sat[j]);
        // }
        // printf("\r\n");
        //修改mask
        for(j=0;j<svr->nsat;j++){
            setBit(svr->cutbuff,97+svr->sat[j]);
        }
        for(j=0;j<svr->nsig;j++){
            setBit(svr->cutbuff,97+64+svr->sig[j]);
        }
        setZero(svr->cutbuff,79);
        //修改消息长度字段
        svr->length = svr->cutbuff_length[0] + (svr->cutbuff_length[1] > 0 ? 1 : 0) - 3;
        svr->cutbuff[2] = svr->length;
        svr->cutbuff[3] = 0x51;
        svr->cutbuff[4] &= 0x0f;
        svr->cutbuff[4] |= 0x40;
        //添加crc24校验
        for(i=0;i<svr->length+3;i++)
        {
            crc=((crc<<8)&0xffffff)^tbl_CRC24Q[(crc >> 16) ^ (svr->cutbuff[i] & 0xFF)];
        }
        svr->cutbuff[svr->length+3]=((crc & 0xff0000) >> 16);
        svr->cutbuff[svr->length+3+1]=((crc & 0xff00) >> 8);
        svr->cutbuff[svr->length+3+2]=(crc & 0xff);
        
        return 1;
    }
}


int decode_rtcm3(rtksvr_t *svr)
{
    u32 ret, week;
    u32 type = getbitu(svr->rtcm.buff, 24, 12);
    if(type == 1125){
        //printf("a 1125\r\n");
        ret = decode_msm5(svr,&svr->rtcm);
    }
    else
    {
        //printf("not 1125 type message\r\n");
    }

    return ret;
}




int input_rtcm3(rtksvr_t *svr, unsigned char data)
{
    int i = 0;
    int ret=0;

    /* synchronize frame  帧同步 */
    if (svr->rtcm.nbyte == 0) /*让rtcm->buff[0]存放D3*/
    {
        if (data != 0xD3)
            return 0;
        svr->rtcm.buff[svr->rtcm.nbyte++] = data;
        return 0;
    }

    svr->rtcm.buff[svr->rtcm.nbyte++] = data; /*让一个完整的rtcm3数据帧逐步存放到rtcm->buff中*/

    if (svr->rtcm.nbyte == 3)
    {
        svr->rtcm.len = getbitu(svr->rtcm.buff, 14, 10) + 3; /* length without parity  提取rtcm数据信息的长度*/
    }

    if (svr->rtcm.nbyte < 3 || svr->rtcm.nbyte < svr->rtcm.len + 3)
    {
        return 0;
    } /*当一个完整的rtcm数据帧存放到rtcm->buff中后，令nbyte=0*/

    /* check parity */
    if (rtk_crc24q(svr->rtcm.buff,svr->rtcm.len)!=getbitu(svr->rtcm.buff,svr->rtcm.len*8,24)) {
        //printf("rtcm3 CRC parity error!!!!!!!!!!!\n");
        return 0;
    }
    svr->rtcm.nbyte = 0;
    //printf("a rtcm is received\r\n");
    ret= decode_rtcm3(svr);

    return ret;
}

u16 decoderaw(rtksvr_t *svr){
    int i,ret=0;
    for (i=0;i<svr->nb;i++) { /*   nb: bytes in input buffers {rov,base} 一个字节一个字节的读入*/
       ret = input_rtcm3(svr,svr->buff[i]);    
    }

}

u16 splicBeiDou(unsigned char* inputbuff,unsigned char* outputbuff,int inputlength){
    rtksvr_t svr;
    int i =0;
    rtksvrinit(&svr);
    for(i=0;i<inputlength;i++){
        svr.buff[i] = inputbuff[i];
    }
    svr.nb=inputlength;
    decoderaw(&svr);
    for(i=0;i<256;i++){
        outputbuff[i] = svr.cutbuff[i];
    }

    return svr.cutbuff_length[0] + 1;

}

